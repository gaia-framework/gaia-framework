using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Win32;

namespace Gaia.Agent.Tray;

internal sealed record UpdatePolicy(string? Folder, bool Managed, int Start, int End)
{
    private const string Policy = @"HKEY_LOCAL_MACHINE\SOFTWARE\Policies\GAIA\LocalAgent";
    public static UpdatePolicy Read() => new(
        Registry.GetValue(Policy, "UpdateDirectory", null) as string,
        Registry.GetValue(Policy, "Managed", 0) is 1,
        Registry.GetValue(Policy, "StartHour", 0) as int? ?? 0,
        Registry.GetValue(Policy, "EndHour", 24) as int? ?? 24);

    internal bool InWindow(int hour) => Start is >= 0 and < 24 && End is >= 0 and <= 24 &&
        (Start < End ? hour >= Start && hour < End : Start > End && (hour >= Start || hour < End));
}

internal sealed class UpdateCoordinator : IDisposable
{
    private readonly ToolStripMenuItem menu;
    private readonly LocalStatus status;
    private readonly System.Windows.Forms.Timer timer = new() { Interval = 6 * 60 * 60 * 1000 };
    private readonly byte[]? key = Release.TrustedKey();
    private bool checking;
    private string? pending;

    public UpdateCoordinator(ToolStripMenuItem menu, LocalStatus status)
    {
        this.menu = menu;
        this.status = status;
        menu.Click += async (_, _) => await CheckAsync(true);
        menu.Enabled = key != null;
        menu.Text = key == null ? "Updates unavailable · Unpinned build" : "Check for updates…";
        if (key == null) return;
        timer.Tick += async (_, _) => await CheckAsync(false);
        timer.Start();
        Application.Idle += Initial;
    }

    internal async void PollRequests()
    {
        if (!checking && status.ConsumeUpdateRequest()) await CheckAsync(false);
    }

    private async void Initial(object? sender, EventArgs args)
    {
        Application.Idle -= Initial;
        await CheckAsync(false);
    }

    internal static string? BlockReason(Release release, UpdatePolicy policy, State state, DateTimeOffset now)
    {
        if (policy.Managed) return "Updates are managed by your administrator.";
        if (!policy.InWindow(now.Hour)) return "Wait for your administrator’s update window.";
        if (Release.Parse(release.MinimumVersion) > Release.Parse(Release.InstalledVersion))
            return "The installed version cannot be retained for safe rollback. Ask your administrator for a managed upgrade.";
        if (state != State.Stopped) return "Finish any active work and disconnect before applying the update.";
        return null;
    }

    private static byte[] ReadSmall(string path, int limit)
    {
        using var file = File.OpenRead(path);
        if (file.Length <= 0 || file.Length > limit) throw new InvalidDataException();
        var bytes = new byte[file.Length];
        file.ReadExactly(bytes);
        return bytes;
    }

    internal static Release VerifyFolder(string directory, byte[] spki, string installed, FileStream file)
    {
        var result = Release.Verify(ReadSmall(Path.Combine(directory, "manifest.json"), 8192),
            ReadSmall(Path.Combine(directory, "manifest.sig"), 128), spki, file, installed, "preview", DateTimeOffset.UtcNow);
        if (!WindowsPackage.Trusted(file.Name)) throw new CryptographicException("Untrusted publisher.");
        WindowsPackage.CheckIdentity(file.Name, result.Version);
        return result;
    }

    private static string PackagePath(string directory)
    {
        if (!Path.IsPathFullyQualified(directory) || !char.IsAsciiLetter(directory[0]) || directory[1] != ':' ||
            !Path.GetFullPath(directory).Equals(directory, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException();
        var path = Path.Combine(directory, "agent.msi");
        if (File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
        return path;
    }

    private async Task CheckAsync(bool interactive)
    {
        if (key == null || checking) return;
        checking = true;
        menu.Enabled = false;
        try
        {
            var policy = UpdatePolicy.Read();
            status.CanCheckUpdates = !string.IsNullOrWhiteSpace(policy.Folder);
            var folder = policy.Folder ?? (interactive ? pending : null);
            if (folder == null)
            {
                if (!interactive) return;
                using var picker = new OpenFileDialog { Filter = "Signed release (manifest.json)|manifest.json",
                    AddToRecent = false, RestoreDirectory = true, Title = "Select the Local Agent update manifest" };
                if (picker.ShowDialog() != DialogResult.OK || Path.GetFileName(picker.FileName) != "manifest.json") return;
                folder = Path.GetDirectoryName(picker.FileName)!;
            }
            using var file = File.OpenRead(PackagePath(folder));
            var update = await Task.Run(() => VerifyFolder(folder, key, Release.InstalledVersion, file));
            pending = folder;
            menu.Text = $"Update to {update.Version}…";
            if (!interactive || !Application.MessageLoop) return;
            var blocked = BlockReason(update, policy, status.Current, DateTimeOffset.Now);
            if (blocked != null)
            {
                MessageBox.Show(blocked, "Local Agent update");
                return;
            }
            if (MessageBox.Show($"Install GAIA Local Agent Preview {update.Version}?\n\n" +
                    "The tray will exit. After Windows Installer finishes, open the tray again from Start. " +
                    "No commands will be replayed.", "Signed Local Agent update", MessageBoxButtons.YesNo,
                    MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            // Hold the source read-only through handoff. Only install from a fresh, private local
            // copy. The worker is stopped, and the per-user tray mutex serializes check requests.
            var cache = Directory.CreateTempSubdirectory("GAIA-Agent-");
            var package = Path.Combine(cache.FullName, "agent.msi");
            file.Position = 0;
            using (var output = new FileStream(package, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                await file.CopyToAsync(output);
            using var staged = File.OpenRead(package);
            var rechecked = await Task.Run(() => VerifyFolder(folder, key, Release.InstalledVersion, staged));
            if (update != rechecked || !Application.MessageLoop ||
                BlockReason(update, UpdatePolicy.Read(), status.Current, DateTimeOffset.Now) != null)
                throw new InvalidDataException();
            var launch = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "msiexec.exe"))
                { UseShellExecute = false, WorkingDirectory = Environment.SystemDirectory };
            foreach (var arg in new[] { "/i", package, "/norestart" }) launch.ArgumentList.Add(arg);
            using var install = Process.Start(launch) ?? throw new InvalidOperationException();
            Application.ExitThread();
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or CryptographicException or
            InvalidDataException or ArgumentException or InvalidOperationException or JsonException or
            System.ComponentModel.Win32Exception or System.Security.SecurityException)
        {
            pending = null;
            menu.Text = "No verified upgrade · Check again…";
            if (interactive) MessageBox.Show("No newer signed compatible update was verified. Check your release folder and publisher.",
                "GAIA Local Agent", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        finally
        {
            checking = false;
            menu.Enabled = true;
        }
    }

    public void Dispose()
    {
        Application.Idle -= Initial;
        timer.Dispose();
    }
}
