using System.Text.Json;

namespace Gaia.Agent.Tray;

internal sealed partial class Supervisor
{
    // This probe owns its child processes and disposable folders. Never read a real device key.
    internal static int VerifyRestart(ushort port)
    {
        using var status = new LocalStatus();
        using var agent = new Supervisor(status);
        var endpoint = new Uri($"http://127.0.0.1:{port}/api/v1");
        bool Reached(State state) => SpinWait.SpinUntil(() => status.Current == state, 9000);
        bool Idle()
        {
            lock (agent.gate) return agent.current == null && agent.worker == null;
        }
        void Crash()
        {
            lock (agent.gate)
            {
                if (agent.worker == null || agent.current == null || status.Current != State.Connected)
                    throw new InvalidOperationException("No registered test worker.");
                agent.worker.Kill();
            }
        }

        agent.Start(endpoint, "gdk_test_budget");
        for (int i = 0; i <= RestartLimit; i++)
        {
            if (!Reached(State.Connected)) return 31;
            Crash();
            if (!Reached(i == RestartLimit ? State.Failed : State.Retrying)) return 32;
        }
        if (!Idle()) return 33;

        agent.Start(endpoint, "gdk_test_disconnect");
        if (!Reached(State.Connected)) return 34;
        Crash();
        if (!Reached(State.Retrying)) return 35;
        agent.Stop();
        Thread.Sleep(1500);
        if (!Idle() || status.Current != State.Stopped) return 36;

        agent.Start(endpoint, "gdk_test_revoked");
        if (!Reached(State.CredentialsRequired) || !SpinWait.SpinUntil(Idle, 3000)) return 37;
        agent.Start(endpoint, "gdk_test_denied");
        if (!Reached(State.Failed) || !SpinWait.SpinUntil(Idle, 3000)) return 38;
        if (ReadLifecycle(State.Connected, """LOCAL_AGENT_LIFECYCLE {"state":"error","reason":"invalid_configuration"}""") != State.Failed)
            return 39;
        if (ReadLifecycle(State.Connected, """LOCAL_AGENT_LIFECYCLE {"state":"error","reason":"permission_denied","details":{"action":"write"}}""") != State.Connected ||
            ReadLifecycle(State.Connected, """LOCAL_AGENT_LIFECYCLE {"state":"error","reason":"auth_failed","details":{"action":"write"}}""") != State.CredentialsRequired)
            return 44;

        var old = Guid.Parse("41c576ca-01b5-4798-a134-2160509b454e");
        agent.Start(endpoint, "gdk_test_migrate", device: old);
        if (!Reached(State.Connected)) return 45;
        status.Permit(System.Diagnostics.Process.GetCurrentProcess());
        if (StatusProbe.Read(1, 3, LocalStatus.Fingerprint(endpoint, old)) != State.Connected ||
            StatusProbe.Read(1, 3, LocalStatus.Fingerprint(endpoint, Guid.NewGuid())) != State.Denied ||
            StatusProbe.Read(1, 3, LocalStatus.Fingerprint(new Uri("https://example.invalid/api/v1"), old)) != State.Denied)
            return 46;
        using (var second = new Supervisor(status))
        {
            try { second.Start(endpoint, "gdk_test_migrate", device: old); return 47; }
            catch (InvalidOperationException) { }
        }
        agent.Stop();
        agent.Start(endpoint, "gdk_test_mismatch", device: old);
        if (!Reached(State.Failed) || !SpinWait.SpinUntil(Idle, 3000)) return 48;

        var root = Directory.CreateTempSubdirectory("GaiaAgentSmoke-").FullName;
        var repository = Directory.CreateDirectory(Path.Join(root, "repository")).FullName;
        var worktrees = Directory.CreateDirectory(Path.Join(root, "worktrees")).FullName;
        var config = Path.Join(root, "scope.json");
        void Grant(string revision) => File.WriteAllText(config, JsonSerializer.Serialize(new
        {
            grants = new { pilot = new { repository, worktrees, branch = "develop", revision } }
        }));
        try
        {
            Grant("first");
            agent.Start(endpoint, "gdk_test_workspace", Workspace.Load(config));
            if (!Reached(State.Connected)) return 40;
            Crash();
            if (!Reached(State.Retrying) || !Reached(State.Connected)) return 41;
            Crash();
            if (!Reached(State.Retrying)) return 42;
            Grant("replaced");
            if (!Reached(State.Failed) || !Idle()) return 43;
            return 0;
        }
        finally
        {
            agent.Stop();
            File.Delete(config);
            Directory.Delete(repository);
            Directory.Delete(worktrees);
            Directory.Delete(root);
        }
    }
}
