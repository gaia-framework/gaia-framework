namespace Gaia.Agent.Tray;

internal sealed class ConnectDialog : SetupDialog
{
    private readonly TextBox address = new() { PlaceholderText = "https://your-server/api/v1" };
    private readonly TextBox secret = new() { UseSystemPasswordChar = true, MaxLength = 2048 };
    private readonly TextBox config = new() { ReadOnly = true, PlaceholderText = "Status only" };
    private readonly TextBox legacy = new() { PlaceholderText = "Leave blank for a new device" };

    public Guid? Device => Guid.TryParseExact(legacy.Text.Trim(), "D", out var id) ? id : null;
    public bool InvalidId => legacy.Text.Trim().Length > 0 && (Device == null || Device == Guid.Empty);
    public Uri? Endpoint => Supervisor.Endpoint(address.Text.Trim());
    public string Key => secret.Text.Trim();
    public string Config => config.Text;

    public ConnectDialog(Uri? server, string? key) : base("Connect this computer")
    {
        Caption("Connect for status only, or choose a Code configuration to share approved repositories.");
        address.Text = server?.AbsoluteUri ?? "";
        address.TextChanged += (_, _) => { secret.Clear(); legacy.Clear(); };
        Field("GAIA server", address);
        secret.Text = server == null ? "" : key ?? "";
        Field("Device key", secret);
        Caption("Use a dedicated key. Changing the server clears it. The tray never saves your key.");
        Field("Existing Assistant device ID (optional)", legacy);
        Caption("Stop the Assistant helper first. Use its ID and matching key. Permissions stay separate.");
        Field("Code configuration (optional)", config);
        var row = new FlowLayoutPanel { AutoSize = true, WrapContents = false };
        var browse = ActionButton("Choose grant file…");
        var clear = ActionButton("Clear");
        clear.Enabled = false;
        config.TextChanged += (_, _) => clear.Enabled = config.Text.Length > 0;
        browse.Click += (_, _) =>
        {
            using var picker = new OpenFileDialog
            {
                Filter = "Private Code configuration (*.json)|*.json", RestoreDirectory = true, AddToRecent = false
            };
            if (picker.ShowDialog(this) == DialogResult.OK) config.Text = picker.FileName;
        };
        clear.Click += (_, _) => config.Clear();
        row.Controls.AddRange([browse, clear]);
        Add(row, 7);
        Caption("In GAIA Code, open Local repositories to grant access to a repository or folder. " +
            "Choose its private JSON file here to review the scope before connecting.");
        Navigation("Review access", defaultAction: true);
    }
}
