namespace Gaia.Agent.Tray;

/// <summary>Host permissions are independent opt-ins bound to the reviewed server and grant file.</summary>
internal sealed class FolderConsentDialog : SetupDialog
{
    private readonly AccessSwitch? register;
    private readonly AccessSwitch? system;
    private readonly AccessSwitch? branches;

    internal bool Register => register?.Checked == true;
    internal bool SystemAccess => system?.Checked == true;
    internal bool Branches => branches?.Checked == true;

    internal FolderConsentDialog(Uri server, Workspace workspace, string identityNote, CodeFeatures features)
        : base("Review Code access")
    {
        Caption(server.AbsoluteUri);
        var count = workspace.Grants.Length;
        Caption(count == 1 ? "1 approved repository" : $"{count} approved repositories", strong: true, above: 14);
        Add(RepositoryList(workspace.Grants), 6);
        Caption("GAIA receives the listed paths. Code sessions may read source and change worktrees. " +
            "Source may reach your model. Desktop control is off.");
        if (workspace.GitHubRepository is { } destination)
        {
            Caption("GitHub export to github.com/" + destination, strong: true, above: 10);
            Caption("An approved push sends reviewed history, including intermediate commits, to this server. " +
                "The server uses GitHub credentials configured in GAIA.");
        }
        else Caption("GitHub export through Code is off.");

        if (features.CanRegister(workspace))
        {
            register = new AccessSwitch(workspace.FolderAccess
                ? "Register approved repositories with this server"
                : "Register this repository with GAIA");
            Add(register, 10);
            var scope = workspace.FolderAccess
                ? "This server must already approve this device."
                : "This server receives the GitHub destination above. Your local GitHub credentials stay on this PC. " +
                  "Link GitHub in GAIA and check that the host policy allows access.";
            register.AccessibleDescription = workspace.GitHubRepository is { } name ? $"github.com/{name}. {scope}" : scope;
            Caption(scope);
            Caption("Shares repository names, base branches, path fingerprints, grant IDs and check availability. " +
                "Disconnect to end registration.");
        }
        else if (workspace.GitHubRepository != null)
            Caption(workspace.RegistrationEligible
                ? "Update Local Agent to register this repository automatically."
                : "Automatic registration is unavailable for grants with debugging enabled.");

        if (features.Branches)
        {
            const string scope = "For this connection, GAIA can list and start tasks from other local branches " +
                "in the approved repositories. Leave this off to use only the branches shown above.";
            branches = new AccessSwitch("Use other local branches") { AccessibleDescription = scope };
            Add(branches, 10);
            Caption(scope);
        }
        if (features.SystemAccess)
        {
            system = new AccessSwitch("Allow full access for this connection");
            Add(system, 10);
            Caption("If the server also allows it, remote sessions can run any command as you, access files " +
                "outside these repositories and use your credentials. Disconnect in the tray to revoke access.");
        }
        Caption(identityNote, above: 10);
        var connect = Navigation("Connect", "Back");
        void Update(object? sender, EventArgs args) =>
            connect.Text = SystemAccess ? "Review full access…" : Register ? "Connect and register" : "Connect";
        if (register != null) register.CheckedChanged += Update;
        if (system != null) system.CheckedChanged += Update;
    }

    private FlowLayoutPanel RepositoryList(Workspace.Grant[] grants)
    {
        // A single expanded grant should use the dialog's own scroll area.
        var multiple = grants.Length > 1;
        var list = new FlowLayoutPanel
        {
            AccessibleName = "Approved repositories and worktrees",
            AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
            MinimumSize = new Size(Column, 0), MaximumSize = new Size(Column, multiple ? 190 : 0),
            FlowDirection = FlowDirection.TopDown, WrapContents = false, AutoScroll = multiple,
            Padding = new Padding(6, 4, 6, 4)
        };
        list.Paint += (_, e) =>
        {
            using var panel = new SolidBrush(Surface);
            if (SystemInformation.HighContrast)
            {
                e.Graphics.FillRectangle(panel, list.ClientRectangle);
                return;
            }
            var radius = list.LogicalToDeviceUnits(14);
            e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            e.Graphics.FillRoundedRectangle(panel, list.ClientRectangle, new Size(radius, radius));
        };
        foreach (var item in grants)
        {
            var row = new FlowLayoutPanel
            {
                AutoSize = true, WrapContents = false, FlowDirection = FlowDirection.TopDown,
                BackColor = Surface, Margin = new Padding(0, 2, 0, 2)
            };
            var title = item.Label ?? Path.GetFileName(item.Repository);
            var name = new RepositoryButton
            {
                Text = $"{title}   ·   {item.Branch}   ·   {(item.Checks ? "Docker check" : "No checks")}",
                FlatStyle = FlatStyle.Flat, Width = Column - 12, Height = 45, Margin = Padding.Empty,
                TextAlign = ContentAlignment.MiddleLeft, UseMnemonic = false, AutoEllipsis = true,
                AccessibleName = $"Show paths for {title}, branch {item.Branch}"
            };
            name.FlatAppearance.BorderSize = 0;
            var details = new Label
            {
                Text = $"Repository   {item.Repository}\nWorktrees   {item.Worktrees}",
                AutoSize = true, MaximumSize = new Size(Column - 56, 0), Visible = false,
                ForeColor = Secondary, UseMnemonic = false, Margin = new Padding(18, 0, 0, 8)
            };
            name.Click += (_, _) =>
            {
                details.Visible = !details.Visible;
                name.Expanded = details.Visible;
                name.AccessibleName = $"{(details.Visible ? "Hide" : "Show")} paths for {title}, branch {item.Branch}";
                name.Invalidate();
                FitToContent();
                if (details.Visible && !list.ClientRectangle.Contains(row.Bounds)) list.ScrollControlIntoView(row);
            };
            list.ClientSizeChanged += (_, _) => name.Width = Math.Max(1, list.ClientSize.Width - list.Padding.Horizontal);
            row.Controls.AddRange([name, details]);
            list.Controls.Add(row);
        }
        return list;
    }
}
