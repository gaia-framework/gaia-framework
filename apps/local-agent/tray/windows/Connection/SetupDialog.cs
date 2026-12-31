using System.Runtime.InteropServices;

namespace Gaia.Agent.Tray;

/// <summary>Single, scrollable connection step. Navigation stays accessible at high display scales.</summary>
internal class SetupDialog : Form
{
    private readonly FlowLayoutPanel content = new()
    {
        AutoSize = true,
        AutoSizeMode = AutoSizeMode.GrowAndShrink,
        WrapContents = false,
        FlowDirection = FlowDirection.TopDown,
        Padding = new Padding(24, 16, 24, 20)
    };

    private readonly FlowLayoutPanel footer = new()
    {
        FlowDirection = FlowDirection.RightToLeft,
        Dock = DockStyle.Bottom,
        Height = 68,
        Padding = new Padding(16, 13, 20, 12)
    };

    private readonly Panel canvas = new() { Dock = DockStyle.Fill, AutoScroll = true };
    private readonly Font heading = new("Segoe UI Semibold", 16);
    private readonly Font label = new("Segoe UI Semibold", 10);
    private readonly Font body = new("Segoe UI", 10);
    internal const int Column = 500;
    private static bool Dark => Application.IsDarkModeEnabled;
    internal static Color Tone(int light, int dark, Color contrast)
        => SystemInformation.HighContrast ? contrast : Color.FromArgb((Dark ? dark : light) | unchecked((int)0xff000000));
    internal static Color TextColor => Tone(0x191919, 0xf5f5f5, SystemColors.ControlText);
    internal static Color Secondary => Tone(0x535353, 0xc6c6c6, SystemColors.ControlText);
    internal static Color Surface => Tone(0xffffff, 0x323232, SystemColors.Window);
    internal static Color Accent => Tone(0x005fb8, 0x60cdff, SystemColors.Highlight);
    internal static Color AccentText => Tone(0xffffff, 0x111111, SystemColors.HighlightText);

    protected SetupDialog(string title)
    {
        Text = "GAIA Local Agent";
        ShowIcon = false;
        Font = body;
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = MinimizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Tone(0xf7f7f7, 0x272727, SystemColors.Control);
        ForeColor = TextColor;
        footer.BackColor = Tone(0xeeeeee, 0x202020, SystemColors.Control);
        canvas.Controls.Add(content);
        Controls.Add(canvas);
        Controls.Add(footer);
        Add(new Label { AutoSize = true, Text = title, Font = heading }, 0, 2);
    }

    [DllImport("dwmapi.dll", ExactSpelling = true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static extern int DwmSetWindowAttribute(nint window, int attribute, in int value, int size);

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        ApplyWindowAppearance();
    }

    protected override void OnSystemColorsChanged(EventArgs e)
    {
        base.OnSystemColorsChanged(e);
        if (IsHandleCreated) ApplyWindowAppearance();
    }

    private void ApplyWindowAppearance()
    {
        if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000)) return;
        const int immersiveDarkMode = 20;
        const int windowCornerPreference = 33;
        const int round = 2;
        // DWM owns the system caption and may ignore the corner preference.
        _ = DwmSetWindowAttribute(Handle, immersiveDarkMode, Dark ? 1 : 0, sizeof(int));
        _ = DwmSetWindowAttribute(Handle, windowCornerPreference, SystemInformation.HighContrast ? 0 : round, sizeof(int));
    }

    protected override void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        FitToContent();
        if (StartPosition == FormStartPosition.CenterScreen) CenterToScreen();
    }

    protected void FitToContent()
    {
        var work = Screen.FromControl(this).WorkingArea;
        var height = Math.Min(work.Height - 96, content.PreferredSize.Height + footer.Height);
        var scroll = content.PreferredSize.Height + footer.Height > height ? SystemInformation.VerticalScrollBarWidth : 0;
        ClientSize = new Size(content.PreferredSize.Width + scroll, height);
        if (Visible && Bottom > work.Bottom) Top = Math.Max(work.Top, work.Bottom - Height);
    }

    protected void Add(Control control, int above = 0, int below = 0)
    {
        control.Margin = new Padding(0, above, 0, below);
        content.Controls.Add(control);
    }

    protected void Caption(string text, bool strong = false, int above = 6) =>
        Add(new Label
        {
            AutoSize = true, Text = text, UseMnemonic = false, MaximumSize = new Size(Column, 0),
            Font = strong ? label : body, ForeColor = strong ? TextColor : Secondary
        }, above, 2);

    protected void Field(string title, TextBox box)
    {
        Caption(title, strong: true, above: 14);
        box.AccessibleName = title;
        box.BackColor = Surface;
        box.ForeColor = TextColor;
        box.BorderStyle = BorderStyle.None;
        box.Location = new Point(10, 8);
        box.Width = Column - 20;
        var panel = new Panel { Size = new Size(Column, 36), BackColor = Surface };
        panel.Controls.Add(box);
        var line = new Panel { Dock = DockStyle.Bottom, Height = 1, BackColor = Secondary };
        panel.Controls.Add(line);
        box.Enter += (_, _) => line.BackColor = Accent;
        box.Leave += (_, _) => line.BackColor = Secondary;
        Add(panel, 3);
    }

    protected static Button ActionButton(string text, bool primary = false)
    {
        var button = new DialogButton
        {
            Text = text, AutoSize = true, MinimumSize = new Size(100, 34), Padding = new Padding(9, 1, 9, 1),
            FlatStyle = FlatStyle.Flat, BackColor = primary ? Accent : Surface, ForeColor = primary ? AccentText : TextColor
        };
        button.FlatAppearance.BorderSize = 1;
        button.FlatAppearance.BorderColor = primary ? Accent : Tone(0xd9d9d9, 0x434343, SystemColors.WindowFrame);
        return button;
    }

    protected Button Navigation(string action, string cancel = "Cancel", bool defaultAction = false)
    {
        var primary = ActionButton(action, true);
        primary.DialogResult = DialogResult.OK;
        var back = ActionButton(cancel);
        back.DialogResult = DialogResult.Cancel;
        footer.Controls.AddRange([back, primary]);
        CancelButton = back;
        AcceptButton = defaultAction ? primary : back;
        return primary;
    }

    internal static bool Confirm(string title, string message, string action)
    {
        using var dialog = new SetupDialog(title);
        dialog.Caption(message);
        dialog.Navigation(action);
        return dialog.ShowDialog() == DialogResult.OK;
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (!disposing) return;
        body.Dispose();
        label.Dispose();
        heading.Dispose();
    }
}
