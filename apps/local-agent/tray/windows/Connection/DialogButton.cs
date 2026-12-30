using System.Drawing.Drawing2D;

namespace Gaia.Agent.Tray;

/// <summary>Round the edge after WinForms paints its native button states and keyboard cues.</summary>
internal sealed class DialogButton : Button
{
    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        if (SystemInformation.HighContrast || Parent == null) return;

        var radius = LogicalToDeviceUnits(9);
        var corner = new Size(radius, radius);
        var bounds = new Rectangle(0, 0, Width - 1, Height - 1);
        using var outside = new GraphicsPath(FillMode.Alternate);
        outside.AddRectangle(Rectangle.Inflate(ClientRectangle, 1, 1));
        outside.AddRoundedRectangle(bounds, corner);
        using var panel = new SolidBrush(Parent.BackColor);
        using var border = new Pen(FlatAppearance.BorderColor);
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        e.Graphics.FillPath(panel, outside);
        e.Graphics.DrawRoundedRectangle(border, bounds, corner);
    }
}
