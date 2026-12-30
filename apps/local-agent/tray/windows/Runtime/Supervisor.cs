using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;

namespace Gaia.Agent.Tray;

internal sealed partial class Supervisor(LocalStatus status) : IDisposable
{
    private const string Lifecycle = "LOCAL_AGENT_LIFECYCLE ";
    private readonly object gate = new();
    private Process? worker;
    private Connection? current;
    private const int RestartLimit = 3;

    // One manual connection owns the retry budget and a volatile key. Never reuse
    // either after a disconnect, denial or replacement of the approved grant.
    private sealed class Connection(Uri endpoint, string key, Workspace? workspace, Guid? device) : IDisposable
    {
        public Guid? Device { get; } = device;
        private readonly EventWaitHandle? reservation = Reserve(endpoint, device);

        private static EventWaitHandle? Reserve(Uri endpoint, Guid? device)
        {
            if (!device.HasValue) return null;
            var key = Convert.ToHexString(LocalStatus.Fingerprint(endpoint, device.Value));
            var hold = new EventWaitHandle(false, EventResetMode.ManualReset, @"Local\Gaia.Agent.Device." + key, out var unique);
            if (unique) return hold;
            hold.Dispose();
            throw new InvalidOperationException("A connection already owns this device.");
        }
        public Uri Endpoint { get; } = endpoint;
        public Workspace? Workspace { get; } = workspace;
        public string Key { get; private set; } = key;
        public byte[]? ImageHash { get; set; }
        public int Restarts { get; set; }
        public bool Registered { get; set; }
        public CancellationTokenSource Lifetime { get; } = new();

        public void Dispose()
        {
            Key = "";
            reservation?.Dispose();
            Lifetime.Cancel();
            Lifetime.Dispose();
        }
    }

    internal static Uri? Endpoint(string? input)
    {
        if (!Uri.TryCreate(input, UriKind.Absolute, out var uri) ||
            uri.UserInfo.Length > 0 || uri.Query.Length > 0 || uri.Fragment.Length > 0 ||
            uri.AbsolutePath.TrimEnd('/') != "/api/v1" ||
            !(uri.Scheme == "https" || uri.Scheme == "http" && uri.IsLoopback)) return null;
        return uri;
    }

    internal static ProcessStartInfo Launch(Uri endpoint, string? key, Workspace? workspace = null)
    {
        var info = new ProcessStartInfo(Path.Combine(AppContext.BaseDirectory, "gaia-local-agent.exe"))
        {
            WorkingDirectory = AppContext.BaseDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        info.Environment.Clear();
        foreach (var keyName in new[] { "SystemRoot", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA" })
            if (Environment.GetEnvironmentVariable(keyName) is { } value) info.Environment[keyName] = value;
        info.Environment["BACKEND_API_URL"] = endpoint.AbsoluteUri.TrimEnd('/');
        if (key != null) info.Environment["LOCAL_AGENT_DEVICE_KEY"] = key;
        var reconnect = workspace?.RequiresFreshConsent is true ? "--no-reconnect" : "--reconnect";
        foreach (var option in new[] { "--auto-session", reconnect, "--lifecycle-events", "--deny-gui" })
            info.ArgumentList.Add(option);
        if (workspace == null)
        {
            foreach (var option in new[] { "--deny-read", "--deny-write", "--deny-shell" })
                info.ArgumentList.Add(option);
        }
        else workspace.Apply(info);
        return info;
    }

    internal static State ReadLifecycle(State previous, string? data)
    {
        if (data is not { Length: <= 16384 } || !data.StartsWith(Lifecycle, StringComparison.Ordinal)) return previous;
        try
        {
            using var json = JsonDocument.Parse(data[Lifecycle.Length..]);
            var item = json.RootElement;
            if (!item.TryGetProperty("state", out var value)) return previous;
            var reason = item.TryGetProperty("reason", out var why) ? why.GetString() : null;
            if (value.GetString() == "error" && reason is ("permission_denied" or "action_failed") &&
                item.TryGetProperty("details", out var details) &&
                details.ValueKind == JsonValueKind.Object && details.TryGetProperty("action", out _))
                return previous; // A denied tool call doesn't invalidate the device.
            return value.GetString() switch
            {
                "registered" => State.Connected,
                "error" or "disconnected" when reason is "auth_failed" or "device_revoked"
                    or "session_expired" or "session_verification_failed" => State.CredentialsRequired,
                "error" or "disconnected" when reason is "permission_denied" or "invalid_configuration"
                    or "device_event_delivery_failed" => State.Failed,
                "stopped" or "stopping" => State.Failed,
                "disconnected" when reason == "normal" => State.Failed,
                "retry_waiting" or "reconnecting" or "disconnected" => State.Retrying,
                "starting" or "connecting" => State.Connecting,
                "error" => State.Retrying,
                _ => previous
            };
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException) { return previous; }
    }

    private static bool RegisteredAs(string? data, Guid device)
    {
        if (data == null || !data.StartsWith(Lifecycle, StringComparison.Ordinal)) return false;
        try
        {
            using var item = JsonDocument.Parse(data[Lifecycle.Length..]);
            return item.RootElement.TryGetProperty("details", out var details) &&
                details.TryGetProperty("deviceId", out var id) && id.TryGetGuid(out var actual) && actual == device;
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException) { return false; }
    }

    internal bool SystemAccess
    {
        get { lock (gate) return current?.Workspace?.SystemAccess is true; }
    }

    public void Start(Uri endpoint, string key, Workspace? workspace = null, Guid? device = null)
    {
        lock (gate)
        {
            if (current != null || worker != null) throw new InvalidOperationException("Disconnect the previous worker first.");
            current = new Connection(endpoint, key, workspace, device);
            try { StartLocked(current); }
            catch
            {
                EndLocked(State.Failed);
                throw;
            }
        }
    }

    private void EndLocked(State state)
    {
        status.ExpectedDevice = null;
        current?.Dispose();
        current = null;
        status.Current = state;
    }

    private void StartLocked(Connection session)
    {
        var workspace = session.Workspace;
        var info = Launch(session.Endpoint, null, workspace);
        if (session.Device is { } id)
        {
            info.ArgumentList.Add("--device-id");
            info.ArgumentList.Add(id.ToString("D"));
        }
        // Hold both files stable until the child starts. Restarts must use exactly
        // the executable and private configuration the user approved.
        using var image = File.Open(info.FileName, FileMode.Open, FileAccess.Read, FileShare.Read);
        var hash = SHA256.HashData(image);
        session.ImageHash ??= hash;
        if (!session.ImageHash.AsSpan().SequenceEqual(hash))
            throw new InvalidOperationException("The Local Agent executable changed.");
        using var config = workspace == null ? null : File.Open(workspace.Config, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (workspace != null && (!Workspace.Supported(workspace) ||
            Workspace.Load(workspace.Config).Fingerprint != workspace.Fingerprint))
            throw new InvalidOperationException("The Code-only runtime or grant changed.");

        var process = new Process { StartInfo = info };
        worker = process;
        process.OutputDataReceived += (_, args) =>
        {
            lock (gate)
            {
                if (worker != process || current != session) return;
                var next = ReadLifecycle(status.Current, args.Data);
                if (next == State.Connected && status.Current != State.Connected && session.Device is { } expected)
                {
                    if (!RegisteredAs(args.Data, expected)) next = State.Failed;
                    else status.ExpectedDevice = LocalStatus.Fingerprint(session.Endpoint, expected);
                }
                if (next is State.CredentialsRequired or State.Failed)
                {
                    EndLocked(next);
                    // A protocol denial can precede WebSocket closure. Do not leave
                    // an unauthorized helper running or let it reconnect by itself.
                    try { if (!process.HasExited) process.Kill(); }
                    catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception) { }
                    return;
                }
                if (next == State.Connected) session.Registered = true;
                status.Current = next;
            }
        };
        status.Current = State.Connecting;
        try
        {
            info.Environment["LOCAL_AGENT_DEVICE_KEY"] = session.Key;
            try { process.Start(); }
            finally { info.Environment.Remove("LOCAL_AGENT_DEVICE_KEY"); }
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            _ = ObserveAsync(process, session);
        }
        catch
        {
            worker = null;
            Terminate(process);
            throw;
        }
    }

    private async Task ObserveAsync(Process process, Connection session)
    {
        // Drain output before testing the exit code. A final revocation or denial
        // must cancel recovery even if the process terminates immediately.
        try { await process.WaitForExitAsync().ConfigureAwait(false); }
        catch (InvalidOperationException) { return; }

        int delay;
        CancellationToken cancellation;
        lock (gate)
        {
            if (worker != process) return;
            worker = null;
            int exit = process.ExitCode;
            process.Dispose();
            if (current != session) return;
            if (session.Workspace?.RequiresFreshConsent == true || exit == 0 || !session.Registered || session.Restarts >= RestartLimit)
            {
                EndLocked(State.Failed);
                return;
            }
            status.Current = State.Retrying;
            delay = 1000 << session.Restarts++;
            cancellation = session.Lifetime.Token;
        }

        try { await Task.Delay(delay, cancellation).ConfigureAwait(false); }
        catch (OperationCanceledException) { return; }

        lock (gate)
        {
            if (current != session || worker != null) return;
            try { StartLocked(session); }
            catch (Exception ex) when (ex is IOException or InvalidOperationException or ArgumentException or
                System.ComponentModel.Win32Exception or JsonException or UnauthorizedAccessException or
                InvalidDataException or FormatException or NotSupportedException)
            {
                EndLocked(State.Failed);
            }
        }
    }

    private static void Terminate(Process process)
    {
        using (process)
        {
            try
            {
                if (!process.HasExited) process.Kill();
                process.WaitForExit(3500);
            }
            catch (InvalidOperationException) { }
        }
    }

    public void Stop()
    {
        Process? active;
        lock (gate)
        {
            active = worker;
            worker = null;
            EndLocked(State.Stopped);
        }
        if (active != null) Terminate(active);
    }

    public void Dispose() => Stop();
}
