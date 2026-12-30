using System.Diagnostics;
using System.Text.Json;
using System.Security.Cryptography;

namespace Gaia.Agent.Tray;

// The administrator registers each handle separately. The tray never reads a key file.
internal sealed record Workspace(string Config, string Repository, string Worktrees, string Branch, bool Checks, string Fingerprint)
{
    internal static Workspace Load(string path)
    {
        if (!ValidPath(path) || new FileInfo(path).Length > 64_000) throw new InvalidDataException();
        var bytes = File.ReadAllBytes(path);
        using var json = JsonDocument.Parse(bytes);
        if (!json.RootElement.TryGetProperty("grants", out var grants) || grants.EnumerateObject().Count() != 1)
            throw new InvalidDataException("Choose a configuration containing exactly one grant.");
        var entry = grants.EnumerateObject().Single().Value;
        string Get(string field) => entry.TryGetProperty(field, out var property) && property.GetString() is { Length: > 0 } value
            ? value : throw new InvalidDataException();
        var repository = Get("repository");
        var worktrees = Get("worktrees");
        var branch = Get("branch");
        if (!ValidPath(repository) || !ValidPath(worktrees) || !Directory.Exists(repository) || !Directory.Exists(worktrees)
            || branch.Length > 250 || branch.Any(char.IsControl)
            || Contains(repository, worktrees) || Contains(worktrees, repository)
            || Contains(repository, path) || Contains(worktrees, path))
            throw new InvalidDataException();
        // Hash the entire grant, including revision, handle, check, image and key-file reference.
        return new(path, repository, worktrees, branch, entry.TryGetProperty("check", out _),
            Convert.ToHexString(SHA256.HashData(bytes)));
    }

    private static bool ValidPath(string path)
        => Path.IsPathFullyQualified(path) && !Path.IsPathRooted(path[2..].TrimStart('\\', '/')) &&
           char.IsAsciiLetter(path[0]) && path[1] == ':' &&
           Path.GetFullPath(path).Equals(path, StringComparison.OrdinalIgnoreCase) &&
           Path.GetPathRoot(path) != path && !path.Contains(';') && !path.Any(char.IsControl) &&
           !File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint);

    private static bool Contains(string directory, string child)
        => Path.GetRelativePath(directory, child) is var relative && !Path.IsPathRooted(relative)
           && relative != ".." && !relative.StartsWith(@"..\", StringComparison.Ordinal);

    internal static bool Supported()
    {
        // Run a zero-credential, no-network probe before allowing Code-only mode.
        var probe = Supervisor.Launch(new Uri("http://127.0.0.1:1/api/v1"), null);
        probe.ArgumentList.Clear();
        probe.ArgumentList.Add("--capabilities-json");
        probe.RedirectStandardInput = true;
        using var process = Process.Start(probe) ?? throw new InvalidOperationException();
        process.StandardInput.Close();
        if (!process.WaitForExit(5000))
        {
            process.Kill();
            return false;
        }
        if (process.ExitCode != 0) return false;
        var result = process.StandardOutput.ReadToEnd();
        if (result.Length is 0 or > 2048) return false;
        using var json = JsonDocument.Parse(result);
        var value = json.RootElement;
        return value.TryGetProperty("version", out var version) && version.GetInt32() == 1
            && value.TryGetProperty("signedCodeWorkspace", out var code) && code.ValueKind == JsonValueKind.True
            && value.TryGetProperty("requireCodeOnly", out var required) && required.ValueKind == JsonValueKind.True;
    }

    internal void Apply(ProcessStartInfo info)
    {
        var programs = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        var git = Path.Combine(programs, @"Git\cmd");
        var docker = Path.Combine(programs, @"Docker\Docker\resources\bin");
        if (!File.Exists(Path.Combine(git, "git.exe")) || (Checks && !File.Exists(Path.Combine(docker, "docker.exe"))))
            throw new InvalidOperationException("Expected Git for Windows and, for checks, Docker Desktop.");
        info.Environment["PATH"] = Checks ? git + ";" + docker : git;
        foreach (var arg in new[] { "--require-code-only", "--code-config", Config, "--allow-root", Repository, "--allow-root", Worktrees })
            info.ArgumentList.Add(arg);
        if (!Checks) info.ArgumentList.Add("--deny-shell");
    }
}
