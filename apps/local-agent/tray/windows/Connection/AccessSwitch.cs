using System.Drawing.Drawing2D;

namespace Gaia.Agent.Tray;

/// <summary>Keep the keyboard and accessibility semantics of the native checkbox.</summary>
internal sealed class AccessSwitch : CheckBox
{
    internal AccessSwitch(string name)
    {
        AutoSize = false;
        Text = name;
        AccessibleName = name;
        Size = new Size(SetupDialog.Column, 34);
        DoubleBuffered = true;
        FlatStyle = FlatStyle.Flat;
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        if (SystemInformation.HighContrast)
        {
            base.OnPaint(e);
            return;
        }

        var graphics = e.Graphics;
        graphics.Clear(BackColor);
        graphics.SmoothingMode = SmoothingMode.AntiAlias;
        var size = LogicalToDeviceUnits(20);
        var track = new Rectangle(Width - size * 2 - 4, (Height - size) / 2, size * 2, size);
        var bounds = new Rectangle(4, 0, track.Left - 12, Height);
        using var fill = new SolidBrush(Checked ? SetupDialog.Accent : SetupDialog.Surface);
        using var stroke = new Pen(Checked ? SetupDialog.Accent : SetupDialog.Secondary);
        var radius = new Size(size, size);
        graphics.FillRoundedRectangle(fill, track, radius);
        graphics.DrawRoundedRectangle(stroke, track, radius);
        using var thumb = new SolidBrush(Checked ? SetupDialog.AccentText : SetupDialog.Secondary);
        var inset = LogicalToDeviceUnits(ClientRectangle.Contains(PointToClient(MousePosition)) ? 3 : 4);
        graphics.FillEllipse(thumb, track.X + inset + (Checked ? size : 0), track.Y + inset,
            size - inset * 2, size - inset * 2);
        TextRenderer.DrawText(graphics, Text, Font, bounds, ForeColor,
            TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
        if (Focused && ShowFocusCues) ControlPaint.DrawFocusRectangle(graphics, ClientRectangle, ForeColor, BackColor);
    }
}
