namespace Gaia.Agent.Tray;

/// <summary>Host permissions are independent opt-ins bound to the reviewed server and grant file.</summary>
internal sealed class FolderConsentDialog : SetupDialog
{
    private const int PageSize = 4;
    private readonly AccessSwitch? register;
    private readonly AccessSwitch? system;
    private readonly AccessSwitch? branches;
    private readonly Font emphasis = new("Segoe UI Semibold", 10);

    internal bool Register => register?.Checked == true;
    internal bool SystemAccess => system?.Checked == true;
    internal bool Branches => branches?.Checked == true;

    internal FolderConsentDialog(Uri server, Workspace workspace, string identityNote, CodeFeatures features)
        : base("Review Code access")
    {
        Caption(server.AbsoluteUri, above: 0);
        var count = workspace.Grants.Length;
        Caption(count == 1 ? "1 approved repository" : $"All {count} approved repositories", strong: true, above: 14);
        if (count > PageSize) Caption("Searching this list does not limit access.", above: 2);
        Add(RepositoryList(workspace.Grants), 6);
        var export = workspace.GitHubRepository == null ? " Desktop control and GitHub export are off." : " Desktop control is off.";
        Caption("GAIA receives the paths shown here. Sessions can read source, share it with your model and edit worktrees." + export);
        if (workspace.GitHubRepository is { } destination)
        {
            Caption("GitHub export to github.com/" + destination, strong: true, above: 10);
            Caption("An approved push sends reviewed history, including intermediate commits, to this server. " +
                "The server uses GitHub credentials configured in GAIA.");
        }

        if (features.CanRegister(workspace))
        {
            var scope = workspace.FolderAccess
                ? "Requires an approved device."
                : "Shares the GitHub destination above. Link GitHub in GAIA and check host policy. Local GitHub credentials stay on this PC.";
            register = Permission(workspace.FolderAccess ? "Register approved repositories" : "Register this repository with GAIA",
                $"{scope} Shares names, base branches, path fingerprints, grant IDs and check availability with this server until you disconnect.");
            if (workspace.GitHubRepository is { } name)
                register.AccessibleDescription = $"github.com/{name}. {register.AccessibleDescription}";
        }
        else if (workspace.GitHubRepository != null)
            Caption(workspace.RegistrationEligible
                ? "Update Local Agent to register this repository automatically."
                : "Automatic registration is unavailable for grants with debugging enabled.");

        if (features.Branches)
            branches = Permission("Use other local branches",
                "Let GAIA list and start tasks on other local branches of these repositories for this connection.");
        if (features.SystemAccess)
            system = Permission("Allow full access for this connection",
                "If the server permits, sessions can run any command as you, read other files and use your credentials. Disconnect in the tray to revoke.");
        Caption(identityNote, above: 10);
        var connect = Navigation("Connect", "Back");
        void Update(object? sender, EventArgs args) =>
            connect.Text = SystemAccess ? "Review full access…" : Register ? "Connect and register" : "Connect";
        if (register != null) register.CheckedChanged += Update;
        if (system != null) system.CheckedChanged += Update;
    }

    private AccessSwitch Permission(string title, string description)
    {
        var group = new Card(new Padding(10, 4, 10, 10));
        var toggle = new AccessSwitch(title)
        {
            AccessibleDescription = description,
            Font = emphasis, BackColor = Surface, Width = Column - 20, Margin = Padding.Empty
        };
        group.Controls.Add(toggle);
        group.Controls.Add(new Label
        {
            AutoSize = true, MaximumSize = new Size(Column - 28, 0), Margin = new Padding(4, 0, 4, 0),
            Text = description, UseMnemonic = false, ForeColor = Secondary, BackColor = Surface
        });
        Add(group, 8);
        return toggle;
    }

    private sealed class Card : FlowLayoutPanel
    {
        public Card(Padding padding)
        {
            DoubleBuffered = ResizeRedraw = AutoSize = true;
            AutoSizeMode = AutoSizeMode.GrowAndShrink;
            MinimumSize = new Size(Column, 0);
            FlowDirection = FlowDirection.TopDown;
            WrapContents = false;
            Padding = padding;
        }

        protected override void OnPaintBackground(PaintEventArgs e)
        {
            base.OnPaintBackground(e);
            using var fill = new SolidBrush(Surface);
            if (SystemInformation.HighContrast)
            {
                e.Graphics.FillRectangle(fill, ClientRectangle);
                return;
            }
            var radius = LogicalToDeviceUnits(14);
            e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            e.Graphics.FillRoundedRectangle(fill, ClientRectangle, new Size(radius, radius));
        }
    }

    private FlowLayoutPanel RepositoryList(Workspace.Grant[] grants)
    {
        var list = new Card(new Padding(6, 5, 6, 5));
        list.AccessibleName = "Approved repositories and worktrees";
        var rows = grants.Select(RepositoryRow).ToArray();
        if (rows.Length > PageSize)
        {
            var search = new TextBox
            {
                Width = 196, BorderStyle = BorderStyle.None, BackColor = Surface, ForeColor = TextColor,
                PlaceholderText = "Find a repository or branch", AccessibleName = "Find a repository or branch",
                Location = new Point(10, 7)
            };
            var previous = PageButton("Previous");
            var next = PageButton("Next");
            var page = new Label
            {
                TextAlign = ContentAlignment.MiddleCenter, ForeColor = Secondary, Size = new Size(68, 32),
                Margin = Padding.Empty, AccessibleName = "Repository page"
            };
            var bar = new FlowLayoutPanel
            {
                Size = new Size(Column - 12, 36), WrapContents = false, Margin = Padding.Empty, BackColor = Surface
            };
            bar.Controls.AddRange([new Label { Text = "Find", TextAlign = ContentAlignment.MiddleLeft,
                Size = new Size(36, 32), Margin = new Padding(7, 0, 0, 0) }, SearchBox(search), page, previous, next]);
            list.Controls.Add(bar);
            var empty = new Label
            {
                Text = "No repositories match.", AutoSize = true, Margin = new Padding(10, 8, 0, 8),
                ForeColor = Secondary, BackColor = Surface
            };
            list.Controls.Add(empty);

            void ShowPage(int index)
            {
                var matches = rows.Where(row => row.Controls[0].Text.Contains(search.Text.Trim(), StringComparison.OrdinalIgnoreCase)).ToArray();
                var pages = (matches.Length + PageSize - 1) / PageSize;
                var visible = matches.Skip(index * PageSize).Take(PageSize).ToArray();
                page.Text = pages > 1 ? $"{index + 1} / {pages}" : matches.Length == 1 ? "1 match" : $"{matches.Length} found";
                previous.Visible = next.Visible = pages > 1;
                previous.Enabled = index > 0;
                next.Enabled = index + 1 < pages;
                empty.Visible = matches.Length == 0;
                list.SuspendLayout();
                foreach (var row in rows) row.Visible = visible.Contains(row);
                list.ResumeLayout(true);
                if (IsHandleCreated) FitToContent();
            }

            var position = 0;
            search.TextChanged += (_, _) => ShowPage(position = 0);
            previous.Click += (_, _) => ShowPage(--position);
            next.Click += (_, _) => ShowPage(++position);
            ShowPage(0);
        }
        list.Controls.AddRange(rows);
        return list;
    }

    private static Panel SearchBox(TextBox input)
    {
        var holder = new Panel
        {
            BackColor = Surface, Size = new Size(216, 33), Margin = new Padding(3, 0, 1, 0)
        };
        holder.Controls.Add(input);
        input.Enter += (_, _) => holder.Invalidate();
        input.Leave += (_, _) => holder.Invalidate();
        holder.Paint += (_, e) =>
        {
            using var pen = new Pen(input.Focused ? Accent : Secondary, input.Focused ? 2 : 1);
            var bounds = Rectangle.Inflate(holder.ClientRectangle, -2, -2);
            var radius = holder.LogicalToDeviceUnits(10);
            e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            e.Graphics.DrawRoundedRectangle(pen, bounds, new Size(radius, radius));
        };
        return holder;
    }

    private static Button PageButton(string text)
    {
        var button = ActionButton(text);
        button.AutoSize = false;
        button.MinimumSize = new Size(72, 32);
        button.Size = button.MinimumSize;
        button.Padding = Padding.Empty;
        button.Margin = new Padding(3, 1, 0, 0);
        button.AccessibleName = $"{text} repositories";
        return button;
    }

    private FlowLayoutPanel RepositoryRow(Workspace.Grant item)
    {
        var row = new FlowLayoutPanel
        {
            AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, WrapContents = false,
            FlowDirection = FlowDirection.TopDown, BackColor = Surface, Margin = Padding.Empty
        };
        var title = item.Label ?? Path.GetFileName(item.Repository);
        var name = new RepositoryButton
        {
            Text = $"{title}   ·   {item.Branch}   ·   {(item.Checks ? "Docker check" : "No checks")}",
            FlatStyle = FlatStyle.Flat, Width = Column - 12, Height = 38, Margin = Padding.Empty,
            TextAlign = ContentAlignment.MiddleLeft, UseMnemonic = false, AutoEllipsis = true,
            AccessibleName = $"Show paths for {title}, branch {item.Branch}"
        };
        name.FlatAppearance.BorderSize = 0;
        var details = new TableLayoutPanel
        {
            AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Visible = false, ColumnCount = 2,
            Margin = new Padding(12, 6, 8, 10)
        };
        AddPath(details, "Repository", item.Repository);
        AddPath(details, "Worktrees", item.Worktrees);
        name.Click += (_, _) =>
        {
            name.Expanded = !name.Expanded;
            details.Visible = name.Expanded;
            name.AccessibleName = $"{(name.Expanded ? "Hide" : "Show")} paths for {title}, branch {item.Branch}";
            name.Invalidate();
            FitToContent();
        };
        row.Controls.AddRange([name, details]);
        return row;
    }

    private void AddPath(TableLayoutPanel panel, string label, string path)
    {
        panel.Controls.Add(new Label { Text = label, Font = emphasis, AutoSize = true, Margin = new Padding(0, 4, 10, 4) });
        panel.Controls.Add(new Label
        {
            AutoSize = true, MaximumSize = new Size(Column - 146, 0), UseMnemonic = false, ForeColor = Secondary,
            Margin = new Padding(0, 4, 0, 4), AccessibleName = $"{label} {path}",
            // Let the renderer wrap at directory boundaries without changing the accessible path.
            Text = WrapPath(path)
        });
    }

    private string WrapPath(string path)
    {
        var lines = new List<string>();
        var current = "";
        foreach (var segment in path.Split('\\'))
        {
            if (current.Length > 0 && TextRenderer.MeasureText(current + segment + "\\", Font).Width > Column - 160)
            {
                lines.Add(current);
                current = "";
            }
            current += segment + "\\";
        }
        lines.Add(current[..^1]);
        return string.Join(Environment.NewLine, lines);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) emphasis.Dispose();
        base.Dispose(disposing);
    }
}
