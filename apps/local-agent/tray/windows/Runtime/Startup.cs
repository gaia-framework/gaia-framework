using Microsoft.Win32;

namespace Gaia.Agent.Tray;

internal static class Startup
{
    private const string Run = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string Value = "GaiaLocalAgentPreview";
    private static readonly string Command = $"\"{Environment.ProcessPath}\"";
    internal static bool Available() => string.Equals(Environment.ProcessPath,
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "GAIA Local Agent Preview", "Gaia.Agent.Tray.exe"), StringComparison.OrdinalIgnoreCase);

    internal static bool Enabled()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(Run);
            return (key?.GetValue(Value) as string) == Command;
        }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException or System.Security.SecurityException) { return false; }
    }

    internal static int Remove()
    {
        if (!Available()) return 2;
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(Run, true);
            if (key != null && (key.GetValue(Value) as string) == Command) key.DeleteValue(Value, false);
            return 0;
        }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException or System.Security.SecurityException) { return 1; }
    }

    internal static void Toggle()
    {
        if (!Available()) return;
        var enabled = Enabled();
        var text = enabled ? "Stop opening the Local Agent tray when you sign in?" :
            "Open the tray when you sign in? It will stay disconnected until you choose a device key.";
        if (MessageBox.Show(text, "Local Agent startup", MessageBoxButtons.YesNo, MessageBoxIcon.Question,
            MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
        try
        {
            using var key = Registry.CurrentUser.CreateSubKey(Run);
            if (enabled && (key.GetValue(Value) as string) == Command) key.DeleteValue(Value, false);
            else if (!enabled && key.GetValue(Value) == null) key.SetValue(Value, Command);
            else throw new IOException();
        }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException or System.Security.SecurityException)
        {
            MessageBox.Show("Check your startup apps policy and try again.", "Startup was not changed");
        }
    }
}
