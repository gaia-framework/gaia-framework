namespace Gaia.Agent.Tray;

internal sealed class ConnectDialog : Form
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

    public ConnectDialog(Uri? server, string? key)
    {
        Text = "Connect Local Agent";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        MaximizeBox = MinimizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        var form = new TableLayoutPanel { AutoSize = true, ColumnCount = 1, Padding = new Padding(18) };
        Controls.Add(form);
        void Caption(string text) => form.Controls.Add(new Label
        {
            Text = text, AutoSize = true, MaximumSize = new Size(420, 0), Margin = new Padding(3, 8, 3, 4)
        });
        Caption("GAIA API endpoint");
        address.Width = 420;
        address.Text = server?.AbsoluteUri ?? "";
        address.TextChanged += (_, _) => { secret.Clear(); legacy.Clear(); };
        form.Controls.Add(address);
        Caption("Device key");
        secret.Width = 420;
        secret.Text = server == null ? "" : key ?? "";
        form.Controls.Add(secret);
        Caption("Use a dedicated device key. Changing the server clears the key. This tray doesn’t save it.");
        Caption("Reuse an Assistant device ID (optional)");
        legacy.Width = 420;
        form.Controls.Add(legacy);
        Caption("First finish local work and stop the Assistant helper. Enter its ID and matching device key. No permissions transfer.");
        Caption("Code workspace (optional)");
        config.Width = 420;
        form.Controls.Add(config);
        var row = new FlowLayoutPanel { AutoSize = true };
        var browse = new Button { Text = "Choose grant file…", AutoSize = true };
        var clear = new Button { Text = "Clear", AutoSize = true };
        browse.Click += (_, _) =>
        {
            using var picker = new OpenFileDialog { Filter = "Private Code configuration (*.json)|*.json", RestoreDirectory = true, AddToRecent = false };
            if (picker.ShowDialog(this) == DialogResult.OK) config.Text = picker.FileName;
        };
        clear.Click += (_, _) => config.Clear();
        row.Controls.AddRange([browse, clear]);
        form.Controls.Add(row);
        Caption("Choose one private configuration created in GAIA Code. Review the repository and access before connecting.");
        var actions = new FlowLayoutPanel { AutoSize = true, Anchor = AnchorStyles.Right, Margin = new Padding(3, 15, 3, 3) };
        var review = new Button { Text = "Review", AutoSize = true, DialogResult = DialogResult.OK };
        var cancel = new Button { Text = "Cancel", AutoSize = true, DialogResult = DialogResult.Cancel };
        actions.Controls.AddRange([review, cancel]);
        form.Controls.Add(actions);
        CancelButton = cancel;
        AcceptButton = review;
    }
}
