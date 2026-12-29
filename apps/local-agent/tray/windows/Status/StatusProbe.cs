using System.Diagnostics;
using System.IO.Pipes;

namespace Gaia.Agent.Tray;

internal static class StatusProbe
{
    // No server connection, device credentials or grants. Used before MSI InstallFinalize.
    internal static int CheckInstallation(string expectedVersion)
    {
        if (expectedVersion != Release.InstalledVersion) return 41;
        try
        {
            if (!Workspace.Supported()) return 42;
            using var status = new LocalStatus();
            status.Permit(Process.GetCurrentProcess());
            return Read(1, 1) == State.Stopped ? 0 : 43;
        }
        catch { return 44; }
    }

    internal static State Read(byte version, byte method, byte[]? digest = null)
    {
        using var client = new NamedPipeClientStream(".", "GAIA.LocalStatus." + Environment.ProcessId,
            PipeDirection.InOut, PipeOptions.CurrentUserOnly | PipeOptions.Asynchronous);
        client.Connect(2500);
        client.Write([version, method]);
        if (digest != null) client.Write(digest);
        Span<byte> answer = stackalloc byte[2];
        client.ReadExactly(answer);
        return answer[0] == 1 ? (State)answer[1] : throw new InvalidDataException();
    }
}
