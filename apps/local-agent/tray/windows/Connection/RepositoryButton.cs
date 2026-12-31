using System.Drawing.Drawing2D;

namespace Gaia.Agent.Tray;

/// <summary>Folder disclosure with the keyboard behavior of a standard button.</summary>
internal sealed class RepositoryButton : Button
{
    [System.ComponentModel.DefaultValue(false)]
    internal bool Expanded { get; set; }

    protected override void OnPaint(PaintEventArgs e)
    {
        if (SystemInformation.HighContrast)
        {
            base.OnPaint(e);
            return;
        }

        var graphics = e.Graphics;
        var width = LogicalToDeviceUnits(34);
        var hover = ClientRectangle.Contains(PointToClient(MousePosition));
        var color = hover || Expanded ? SetupDialog.Tone(0xf0f0f0, 0x414141, SystemColors.Control) : SetupDialog.Surface;
        graphics.Clear(SetupDialog.Surface);
        if (hover || Expanded)
        {
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            var radius = LogicalToDeviceUnits(10);
            using var fill = new SolidBrush(color);
            graphics.FillRoundedRectangle(fill, ClientRectangle, new Size(radius, radius));
        }
        using var icons = new Font("Segoe Fluent Icons", 11);
        const TextFormatFlags centered = TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter;
        TextRenderer.DrawText(graphics, "\uE8B7", icons, new Rectangle(0, 0, width, Height), SetupDialog.Accent, centered);
        TextRenderer.DrawText(graphics, Expanded ? "\uE70E" : "\uE76C", icons,
            new Rectangle(Width - width, 0, width, Height), SetupDialog.Secondary, centered);
        TextRenderer.DrawText(graphics, Text, Font, new Rectangle(width, 0, Width - 2 * width, Height), ForeColor,
            TextFormatFlags.EndEllipsis | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine);
        if (Focused && ShowFocusCues) ControlPaint.DrawFocusRectangle(graphics, ClientRectangle, ForeColor, color);
    }
}
