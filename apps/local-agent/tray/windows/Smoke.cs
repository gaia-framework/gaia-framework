using System.Diagnostics;
using System.IO.Pipes;

namespace Gaia.Agent.Tray;

internal static class Smoke
{
    // No server connection, device credentials or grants. Used before MSI InstallFinalize.
    internal static int CheckInstallation(string expectedVersion)
    {
        if (expectedVersion != Release.InstalledVersion) return 41;
        try
        {
            if (!Workspace.Supported()) return 42;
            using var status = new LocalStatus();
            status.Permit(Process.GetCurrentProcess());
            return Read(1, 1) == State.Stopped ? 0 : 43;
        }
        catch { return 44; }
    }

    public static int Run()
    {
        using var status = new LocalStatus();
        if (Read(1, 1) != State.Denied) return 10;
        using (var aborted = new NamedPipeClientStream(".", "GAIA.LocalStatus." + Environment.ProcessId,
            PipeDirection.InOut, PipeOptions.CurrentUserOnly))
        {
            aborted.Connect(2500);
            aborted.WriteByte(1);
        }
        status.Permit(Process.GetCurrentProcess());
        if (Read(2, 1) != State.Denied || Read(1, 2) != State.Denied || Read(1, 1) != State.Stopped) return 11;
        status.Current = State.Connecting;
        if (Read(1, 1) != State.Connecting) return 12;
        status.Revoke();
        if (Read(1, 1) != State.Denied || Read(1, 5) != State.Denied) return 13;
        status.Permit(Process.GetCurrentProcess());
        if (Read(1, 4) != State.Denied || Read(1, 5) != State.Denied || status.ConsumeUpdateRequest()) return 51;
        status.CanCheckUpdates = true;
        if (Read(1, 4) != State.Connecting || status.ConsumeUpdateRequest()) return 52;
        if (Read(1, 5) != State.Connecting || !status.ConsumeUpdateRequest()) return 53;
        if (Read(1, 5) != State.Connecting || status.ConsumeUpdateRequest()) return 54;
        status.Revoke();
        if (Read(1, 4) != State.Denied || Read(1, 5) != State.Denied || status.ConsumeUpdateRequest()) return 55;
        if (Supervisor.Endpoint("http://not-loopback.invalid/api/v1") != null ||
            Supervisor.Endpoint("https://key@example.invalid/api/v1") != null) return 14;
        var start = Supervisor.Launch(new Uri("http://127.0.0.1:1/api/v1"), null);
        if (start.Environment.ContainsKey("API_KEY") || start.Environment.ContainsKey("LOCAL_AGENT_DEVICE_KEY") ||
            start.Environment.ContainsKey("LOCAL_AGENT_UNRESTRICTED")) return 15;
        if (new[] { "read", "write", "gui", "shell" }.Any(item => !start.ArgumentList.Contains("--deny-" + item))) return 16;
        // The unsigned local SEA must reject an absent device credential before attempting a connection.
        using var child = Process.Start(start);
        if (child == null || !child.WaitForExit(12000) || child.ExitCode != 1 ||
            !child.StandardError.ReadToEnd().Contains("is required when using --auto-session", StringComparison.Ordinal))
            return 17;
        if (!Workspace.Supported()) return 18;
        if (Supervisor.ReadLifecycle(State.Connected, "LOCAL_AGENT_LIFECYCLE {") != State.Connected ||
            Supervisor.ReadLifecycle(State.Retrying, """LOCAL_AGENT_LIFECYCLE {"state":"registered"}""") != State.Connected ||
            Supervisor.ReadLifecycle(State.Connected, """LOCAL_AGENT_LIFECYCLE {"state":"disconnected","reason":"device_revoked"}""") != State.CredentialsRequired)
            return 19;
        using var controller = new Supervisor(status);
        using var server = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0);
        server.Start();
        var endpoint = new Uri($"http://127.0.0.1:{((System.Net.IPEndPoint)server.LocalEndpoint).Port}/api/v1");
        server.Stop();
        controller.Start(endpoint, "gdk_test_placeholder");
        if (!SpinWait.SpinUntil(() => status.Current == State.Retrying, 8000)) return 20;
        using var returning = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, endpoint.Port);
        returning.Start();
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(35));
        var accept = returning.AcceptTcpClientAsync(deadline.Token).AsTask();
        if (!accept.Wait(24000)) return 25;
        using var incoming = accept.Result;
        using var network = incoming.GetStream();
        var packet = new byte[4096];
        if (network.ReadAsync(packet.AsMemory(), deadline.Token).AsTask().GetAwaiter().GetResult() == 0) return 21;
        network.Write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"u8);
        if (!SpinWait.SpinUntil(() => status.Current == State.CredentialsRequired, 8000)) return 22;
        controller.Stop();
        returning.Stop();
        var grant = Environment.GetEnvironmentVariable("GAIA_TEST_GRANT");
        var workspace = string.IsNullOrWhiteSpace(grant) ? null : Workspace.Load(grant);
        if (workspace != null)
        {
            var configured = Supervisor.Launch(endpoint, null, workspace);
            if (!configured.ArgumentList.Contains("--require-code-only") ||
                !configured.ArgumentList.Contains("--deny-gui") ||
                configured.ArgumentList.Count(value => value == "--allow-root") != 2 ||
                configured.ArgumentList.Contains("--deny-shell") == workspace.Checks ||
                configured.ArgumentList.Contains("--unrestricted")) return 26;
        }
        controller.Start(endpoint, "gdk_test_replacement", workspace);
        if (!SpinWait.SpinUntil(() => status.Current == State.Retrying, 8000)) return 23;
        controller.Stop();
        if (status.Current != State.Stopped) return 24;
        return 0;
    }

    internal static State Read(byte version, byte method, byte[]? digest = null)
    {
        using var client = new NamedPipeClientStream(".", "GAIA.LocalStatus." + Environment.ProcessId,
            PipeDirection.InOut, PipeOptions.CurrentUserOnly | PipeOptions.Asynchronous);
        client.Connect(2500);
        client.Write([version, method]);
        if (digest != null) client.Write(digest);
        Span<byte> answer = stackalloc byte[2];
        client.ReadExactly(answer);
        return answer[0] == 1 ? (State)answer[1] : throw new InvalidDataException();
    }
}
