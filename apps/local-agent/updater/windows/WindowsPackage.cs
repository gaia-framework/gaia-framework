using System.Runtime.InteropServices;
using System.Text;

namespace Gaia.Agent.Tray;

// Windows Installer owns changes to program files, product registration and rollback.
// Verify the OS signature as well as the independently pinned release manifest.
internal static class WindowsPackage
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private sealed class FileInfo
    {
        public uint Size = (uint)Marshal.SizeOf<FileInfo>();
        [MarshalAs(UnmanagedType.LPWStr)] public string File = "";
        public IntPtr Handle, Subject;
    }

    [StructLayout(LayoutKind.Sequential)]
    private sealed class TrustData
    {
        public uint Size = (uint)Marshal.SizeOf<TrustData>();
        public IntPtr Callback, Client;
        public uint UI = 2, Revocation = 1, Type = 1;
        public IntPtr File;
        public uint Action;
        public IntPtr State, Url;
        public uint Flags = 0x80, Context;
        public IntPtr SignatureSettings;
    }

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern int WinVerifyTrust(IntPtr parent, ref Guid action, [In] TrustData data);

    internal static bool Trusted(string path)
    {
        var file = new FileInfo { File = path };
        var trust = new TrustData { File = Marshal.AllocHGlobal(Marshal.SizeOf<FileInfo>()) };
        var policy = new Guid("00AAC56B-CD44-11D0-8CC2-00C04FC295EE");
        try
        {
            Marshal.StructureToPtr(file, trust.File, false);
            return WinVerifyTrust(new IntPtr(-1), ref policy, trust) == 0;
        }
        finally
        {
            Marshal.DestroyStructure<FileInfo>(trust.File);
            Marshal.FreeHGlobal(trust.File);
        }
    }

    [DllImport("msi.dll", CharSet = CharSet.Unicode)]
    private static extern uint MsiOpenDatabaseW(string path, IntPtr access, out uint db);
    [DllImport("msi.dll", CharSet = CharSet.Unicode)]
    private static extern uint MsiDatabaseOpenViewW(uint db, string query, out uint view);
    [DllImport("msi.dll")]
    private static extern uint MsiViewExecute(uint view, uint input);
    [DllImport("msi.dll")]
    private static extern uint MsiViewFetch(uint view, out uint record);
    [DllImport("msi.dll", CharSet = CharSet.Unicode)]
    private static extern uint MsiRecordGetStringW(uint record, uint field, StringBuilder value, ref uint length);
    [DllImport("msi.dll")]
    private static extern uint MsiCloseHandle(uint handle);

    internal static void CheckIdentity(string package, string version)
    {
        if (MsiOpenDatabaseW(package, IntPtr.Zero, out uint db) != 0) throw new InvalidDataException();
        try
        {
            if (Read(db, "UpgradeCode") != "{0A1FC476-7F8B-42B8-92EF-B30A6B041699}" ||
                Read(db, "ProductVersion") != version || Read(db, "ProductName") != "GAIA Local Agent Preview")
                throw new InvalidDataException("The installer has a different product identity or version.");

            // Read the compiled sequence. The previous installation must be removed inside
            // the same rollback transaction and payload health verified before commit.
            var initialize = Order(db, "InstallInitialize");
            var remove = Order(db, "RemoveExistingProducts");
            var copy = Order(db, "InstallFiles");
            var gate = Order(db, "CheckAgent");
            var finish = Order(db, "InstallFinalize");
            if (initialize <= 0 || initialize >= remove || remove >= copy || copy >= gate || gate >= finish ||
                Query(db, "SELECT `Target` FROM `CustomAction` WHERE `Action`='CheckAgent'") != "--health-test " + version ||
                Query(db, "SELECT `Source` FROM `CustomAction` WHERE `Action`='CheckAgent'") != "TrayExe" ||
                // Deferred executable from an installed file, synchronous and failure-checked.
                Query(db, "SELECT `Type` FROM `CustomAction` WHERE `Action`='CheckAgent'") != "1042" ||
                Query(db, "SELECT `Condition` FROM `InstallExecuteSequence` WHERE `Action`='CheckAgent'") != "NOT REMOVE AND NOT Installed")
                throw new InvalidDataException("Missing transactional upgrade checks.");
        }
        finally { MsiCloseHandle(db); }
    }

    private static int Order(uint db, string action) =>
        int.TryParse(Query(db, $"SELECT `Sequence` FROM `InstallExecuteSequence` WHERE `Action`='{action}'"), out var n)
            ? n : throw new InvalidDataException();

    private static string Read(uint db, string name) =>
        Query(db, $"SELECT `Value` FROM `Property` WHERE `Property`='{name}'");

    private static string Query(uint db, string query)
    {
        if (MsiDatabaseOpenViewW(db, query, out uint view) != 0) throw new InvalidDataException();
        try
        {
            if (MsiViewExecute(view, 0) != 0 || MsiViewFetch(view, out uint record) != 0)
                throw new InvalidDataException();
            try
            {
                var result = new StringBuilder(256);
                uint length = 256;
                if (MsiRecordGetStringW(record, 1, result, ref length) != 0) throw new InvalidDataException();
                return result.ToString();
            }
            finally { MsiCloseHandle(record); }
        }
        finally { MsiCloseHandle(view); }
    }
}
