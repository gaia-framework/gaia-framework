using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Gaia.Agent.Tray;

internal enum State : byte { Denied, Stopped, Connecting, Connected, Failed, CredentialsRequired, Retrying }

// Status queries only. No paths, machine credentials, logs, or operational requests cross this pipe.
internal sealed class LocalStatus : IDisposable
{
    private readonly object gate = new();
    private readonly Dictionary<int, (Process Peer, long Deadline)> peers = [];
    private readonly CancellationTokenSource stop = new();
    private readonly string name = "GAIA.LocalStatus." + Environment.ProcessId;
    private readonly Task server;
    internal volatile State Current = State.Stopped;
    internal volatile bool CanCheckUpdates;
    private int updateRequested;
    private long nextRequest;
    internal bool ConsumeUpdateRequest() => Interlocked.Exchange(ref updateRequested, 0) != 0;
    private bool AskForUpdateCheck()
    {
        if (!CanCheckUpdates) return false;
        // The pipe has one reader. Coalesce simultaneous requests from both clients.
        if (Environment.TickCount64 >= nextRequest)
        {
            nextRequest = Environment.TickCount64 + 60_000;
            Interlocked.Exchange(ref updateRequested, 1);
        }
        return true;
    }
    internal volatile byte[]? ExpectedDevice;
    internal static byte[] Fingerprint(Uri endpoint, Guid device)
        => System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(
            endpoint.AbsoluteUri.TrimEnd('/') + "|" + device.ToString("D")));

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetNamedPipeClientProcessId(SafePipeHandle handle, out uint id);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetNamedPipeClientSessionId(SafePipeHandle handle, out uint session);

    public LocalStatus()
    {
        server = ServeAsync(stop.Token);
    }

    public void Permit(Process peer)
    {
        lock (gate)
        {
            var id = peer.Id;
            _ = peer.SafeHandle;
            if (peers.Remove(id, out var older)) older.Peer.Dispose();
            peers[id] = (peer, Environment.TickCount64 + 300_000);
        }
    }

    public void Revoke()
    {
        lock (gate)
        {
            foreach (var permit in peers.Values) permit.Peer.Dispose();
            peers.Clear();
        }
    }

    private bool Allowed(int pid, uint session)
    {
        lock (gate)
        {
            if (!peers.TryGetValue(pid, out var permit)) return false;
            if (permit.Deadline > Environment.TickCount64 && !permit.Peer.HasExited)
                return permit.Peer.SessionId == session;
            permit.Peer.Dispose();
            peers.Remove(pid);
            return false;
        }
    }

    private async Task ServeAsync(CancellationToken cancellation)
    {
        await using var pipe = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly | PipeOptions.FirstPipeInstance);
        while (!cancellation.IsCancellationRequested)
        {
            try
            {
                await pipe.WaitForConnectionAsync(cancellation).ConfigureAwait(false);
                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
                deadline.CancelAfter(TimeSpan.FromSeconds(2));
                var packet = new byte[2];
                await pipe.ReadExactlyAsync(packet, deadline.Token).ConfigureAwait(false);
                bool accept = packet is [1, 1 or 3 or 4 or 5] &&
                    GetNamedPipeClientProcessId(pipe.SafePipeHandle, out var id) &&
                    GetNamedPipeClientSessionId(pipe.SafePipeHandle, out var session) && Allowed((int)id, session);
                if (accept && packet[1] == 4) accept = CanCheckUpdates;
                if (accept && packet[1] == 5) accept = AskForUpdateCheck();
                // Always drain the fixed-size digest. Leaving unread request bytes on Windows
                // can discard a denial response when the server disconnects the pipe.
                if (packet is [1, 3])
                {
                    var identity = new byte[32];
                    await pipe.ReadExactlyAsync(identity, deadline.Token);
                    accept = accept && Current == State.Connected && ExpectedDevice is { } known &&
                        System.Security.Cryptography.CryptographicOperations.FixedTimeEquals(known, identity);
                }
                await pipe.WriteAsync(new byte[] { 1, (byte)(accept ? Current : State.Denied) }, deadline.Token)
                    .ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is IOException or OperationCanceledException) { }
            finally
            {
                try { pipe.Disconnect(); }
                catch (InvalidOperationException) when (!pipe.IsConnected) { }
            }
        }
    }

    public void Dispose()
    {
        stop.Cancel();
        Revoke();
        try { server.GetAwaiter().GetResult(); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or OperationCanceledException) { }
        stop.Dispose();
    }
}
