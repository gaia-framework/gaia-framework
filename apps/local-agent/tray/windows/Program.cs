using System.ComponentModel;
using System.Diagnostics;
using System.Security.Principal;

namespace Gaia.Agent.Tray;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (args is ["--health-test", var version]) return StatusProbe.CheckInstallation(version);
        if (args is ["--remove-login"]) return Startup.Remove();
        if (args is ["--self-test"]) return Smoke.Run();
        if (args is ["--self-test-restart", var value] && ushort.TryParse(value, out var port) && port > 0)
            return Supervisor.VerifyRestart(port);
        if (args.Length > 0) return 2;
        using var identity = WindowsIdentity.GetCurrent();
        if (identity.User == null || new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator)) return 2;
        using var mutex = new Mutex(true, @"Local\Gaia.LocalAgentPreview." + identity.User.Value, out var owner);
        if (!owner) return 3;
        ApplicationConfiguration.Initialize();
        Application.SetColorMode(SystemColorMode.System);
        using var status = new LocalStatus();
        using var agent = new Supervisor(status);
        using var menu = new ContextMenuStrip();
        using var icon = new NotifyIcon
        {
            Icon = SystemIcons.Application,
            ContextMenuStrip = menu,
            Text = "GAIA Local Agent Preview",
            Visible = true
        };
        var summary = new ToolStripMenuItem { Enabled = false };
        var connect = new ToolStripMenuItem("Connect device…");
        var disconnect = new ToolStripMenuItem("Disconnect");
        var allow = new ToolStripMenuItem("Allow status checks for 5 minutes");
        menu.Items.AddRange(new ToolStripItem[] { summary, connect, disconnect, new ToolStripSeparator(), allow });
        menu.Items.Add("Revoke status access", null, (_, _) => status.Revoke());
        var startup = new ToolStripMenuItem("Open tray at sign-in");
        startup.Click += (_, _) => Startup.Toggle();
        var check = new ToolStripMenuItem();
        using var updates = new UpdateCoordinator(check, status);
        menu.Items.AddRange(new ToolStripItem[] { new ToolStripSeparator(), startup, check });
        menu.Items.Add("Exit", null, (_, _) =>
        {
            if (status.Current != State.Stopped && !Confirm("Exit Local Agent? Active local work may be interrupted. Remote sessions will continue.")) return;
            Application.ExitThread();
        });
        var endpoint = Supervisor.Endpoint(Environment.GetEnvironmentVariable("GAIA_TRAY_ENDPOINT"));
        var initial = Environment.GetEnvironmentVariable("LOCAL_AGENT_DEVICE_KEY");
        Environment.SetEnvironmentVariable("LOCAL_AGENT_DEVICE_KEY", null, EnvironmentVariableTarget.Process);
        using var monitor = new System.Windows.Forms.Timer { Interval = 1500 };
        State shown = State.Stopped;
        monitor.Tick += (_, _) =>
        {
            updates.PollRequests();
            var state = status.Current;
            if (shown == state) return;
            shown = state;
            icon.Text = agent.SystemAccess ? "GAIA Local Agent · Full access enabled" : $"GAIA Local Agent · {StatusLabel(state)}";
            if (state == State.CredentialsRequired)
                icon.ShowBalloonTip(6000, "Reconnect GAIA Local Agent",
                    "Open the tray and choose Update device key to sign in again.", ToolTipIcon.Warning);
        };
        monitor.Start();
        connect.Click += (_, _) =>
        {
            using var dialog = new ConnectDialog(endpoint, initial);
            initial = null;
            while (dialog.ShowDialog() == DialogResult.OK)
            {
                if (dialog.InvalidId || dialog.Endpoint is not { } server || !dialog.Key.StartsWith("gdk_", StringComparison.Ordinal)
                    || dialog.Key.Any(char.IsWhiteSpace) || dialog.Key.Length < 5)
                {
                    MessageBox.Show("Check the optional device ID. Use an HTTPS or local API endpoint ending in /api/v1 and a dedicated device key.",
                        "Check connection settings", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    continue;
                }
                try
                {
                    var workspace = dialog.Config == "" ? null : Workspace.Load(dialog.Config);
                    var identityNote = dialog.Device is { } legacy ? $"Reuse Assistant device {legacy}. No permissions transfer." :
                        "Do not share a device with a running Assistant.";
                    if (workspace != null)
                    {
                        using var review = new FolderConsentDialog(server, workspace, identityNote, Workspace.Probe());
                        if (review.ShowDialog() != DialogResult.OK) continue;
                        if (review.Register) workspace = workspace.WithRegistration();
                        if (review.Branches) workspace = workspace.WithBranches();
                        if (review.SystemAccess)
                        {
                            if (!SetupDialog.Confirm("Allow full access to this PC?",
                                $"Only continue if you trust {server} and everyone with access to this device on that server.\n\n" +
                                "Full-access sessions can run arbitrary commands as you, read or change any files you can access, " +
                                "and use existing credentials including GitHub CLI logins, even if GitHub export is off.\n\n" +
                                "This applies to this connection only. Disconnect in the tray to revoke it.",
                                "Allow and connect")) continue;
                            workspace = workspace.WithSystemAccess();
                        }
                    }
                    else
                    {
                        if (!SetupDialog.Confirm("Connect for status only?", $"{server}\n\nFile, shell and desktop controls " +
                            $"are disabled.\n\n{identityNote}", "Connect")) continue;
                    }
                    endpoint = server;
                    agent.Stop();
                    agent.Start(server, dialog.Key, workspace, dialog.Device);
                    return;
                }
                catch (Exception ex) when (ex is IOException or InvalidOperationException or Win32Exception or
                    ArgumentException or System.Text.Json.JsonException or UnauthorizedAccessException or InvalidDataException or FormatException)
                {
                    MessageBox.Show("Use a current Local Agent, Git for Windows and Docker Desktop for checks. Choose a file with one individual grant or approved folder repositories. Keep the two scopes in separate files.",
                        "Unable to connect", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
            }
        };
        disconnect.Click += (_, _) =>
        {
            if (!agent.SystemAccess && status.Current is (State.Connected or State.Retrying) &&
                !Confirm("Disconnect Local Agent? Finish active local work first. Remote sessions will continue.")) return;
            agent.Stop();
        };
        menu.Opening += (_, _) =>
        {
            summary.Text = $"{StatusLabel(status.Current)} · v{Release.InstalledVersion} · Process {Environment.ProcessId}";
            startup.Enabled = Startup.Available();
            startup.Checked = startup.Enabled && Startup.Enabled();
            connect.Text = status.Current == State.CredentialsRequired ? "Update device key…" : "Connect device…";
            disconnect.Enabled = status.Current != State.Stopped;
            disconnect.Text = agent.SystemAccess ? "Revoke full access and disconnect" : "Disconnect";
            connect.Enabled = status.Current is State.Stopped or State.CredentialsRequired or State.Failed;
            while (allow.DropDownItems.Count > 0) allow.DropDownItems[0].Dispose();
            foreach (var name in new[] { "GaiaCode", "GaiaDesktop.WinUI" })
            {
                foreach (var peer in Process.GetProcessesByName(name))
                {
                    using (peer)
                    {
                        int id = peer.Id;
                        allow.DropDownItems.Add($"{name} · {id}", null, (_, _) => Grant(status, id));
                    }
                }
            }
            allow.Enabled = allow.DropDownItems.Count > 0;
        };
        Application.Run();
        return 0;
    }

    private static string StatusLabel(State state) => state switch
    {
        State.CredentialsRequired => "Device key required",
        State.Retrying => "Reconnecting…",
        _ => state.ToString()
    };

    private static bool Confirm(string message)
        => SetupDialog.Confirm("GAIA Local Agent", message, "Continue");

    private static void Grant(LocalStatus status, int id)
    {
        Process? peer = null;
        try
        {
            peer = Process.GetProcessById(id);
            if (peer.ProcessName is not ("GaiaCode" or "GaiaDesktop.WinUI") || peer.MainModule?.FileName is not { } image) return;
            if (!Confirm($"Allow this process to check connection status for five minutes?\n\n{image}\nProcess {id}\n\n" +
                         "This permits read-only release checks on configured builds. It cannot install an update. " +
                         "Check the path and process ID before allowing. This preview does not verify client signatures.")) return;
            if (peer.HasExited) return;
            status.Permit(peer);
            peer = null;
        }
        catch (Exception ex) when (ex is ArgumentException or Win32Exception or InvalidOperationException) { }
        finally { peer?.Dispose(); }
    }
}
