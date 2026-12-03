// Compile with GaiaProtectedVhdxExt4.cs inside the selected Windows storage owner.
// This primitive does not acquire VM fences or authenticate an operator. Its in-process
// authority callback must verify the exact current storage grant, stopped writers,
// active/saved attachment graph and external staging custody for the complete operation.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

public static partial class GaiaProtectedVhdxExt4
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct CloneV2
    {
        public Guid UniqueId;
        public ulong MaximumSize;
        public uint BlockSize, SectorSize, PhysicalSectorSize;
        public IntPtr ParentPath;
        [MarshalAs(UnmanagedType.LPWStr)] public string SourcePath;
        public uint OpenFlags;
        public VirtualStorageType ParentType, SourceType;
        public Guid Resiliency;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct CloneParameters { public uint Version; public CloneV2 V2; }

    [DllImport("virtdisk.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern uint CreateVirtualDisk(ref VirtualStorageType storage, string name, uint access,
        byte[] securityDescriptor, uint flags, uint providerFlags, ref CloneParameters parameters,
        IntPtr overlapped, out SafeFileHandle result);

    static string SnapshotHash(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

    static void SnapshotFields(JsonElement value, params string[] names)
    {
        var remaining = new HashSet<string>(names, StringComparer.Ordinal);
        foreach (var entry in value.EnumerateObject())
            Require(remaining.Remove(entry.Name), "Unexpected or duplicate snapshot selection field");
        Require(remaining.Count == 0, "Incomplete snapshot selection");
    }

    static string SnapshotPath(string path)
    {
        Require(path != null && Regex.IsMatch(path, @"\A[A-Za-z]:\\") && path.IndexOf(':', 2) < 0 &&
            Path.GetFullPath(path) == path && new DriveInfo(Path.GetPathRoot(path)).DriveType == DriveType.Fixed,
            "A canonical fixed local NTFS path is required");
        foreach (string part in path.Substring(3).Split('\\'))
            Require(Regex.IsMatch(part, @"\A[A-Za-z0-9][A-Za-z0-9 ._-]{0,159}\z") &&
                !part.EndsWith('.') && !part.EndsWith(' '), "Unsafe NTFS path component");
        return path;
    }

    sealed class SnapshotHeld : IDisposable
    {
        readonly Stack<IDisposable> resources = new();
        readonly Dictionary<string,SafeFileHandle> directories = new(StringComparer.OrdinalIgnoreCase);

        public SafeFileHandle Directory(string path)
        {
            SnapshotPath(path);
            var cursor = Path.GetPathRoot(path);
            foreach (var part in path.Substring(3).Split('\\'))
            {
                cursor = Path.Join(cursor, part);
                if (!directories.ContainsKey(cursor))
                {
                    var h = OpenDevicePath(cursor, ListDirectory | ReadAttributes | ReadControl,
                        ShareRead | ShareWrite, BackupSemantics | OpenReparsePoint);
                    resources.Push(h);
                    AssertAncestor(h, cursor);
                    directories.Add(cursor, h);
                }
            }
            return directories[path];
        }

        public FileStream File(string path)
        {
            SnapshotPath(path);
            Directory(Path.GetDirectoryName(path));
            var h = OpenDevicePath(path, ReadData | ReadControl, ShareRead, OpenReparsePoint);
            resources.Push(h);
            var id = Identity(h);
            AssertFinalPath(h, path);
            Require((id.Attributes & 0x410) == 0 && id.Links == 1, "Linked or redirected snapshot member");
            AssertNtfs(h, id.VolumeSerial);
            var stream = new FileStream(h, FileAccess.Read, 1024 * 1024, false);
            resources.Push(stream);
            return stream;
        }

        public void Dispose() { while (resources.Count > 0) resources.Pop().Dispose(); }
    }

    static string SnapshotOwnerAccess(SafeFileHandle handle)
    {
        Check(GetSecurityInfo(handle, 1, 5, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero,
            out var descriptor), "Read held owner and DACL");
        try
        {
            uint n = GetSecurityDescriptorLength(descriptor);
            Require(n >= 20 && n <= 65556, "Unexpected security descriptor length");
            var bytes = new byte[n];
            Marshal.Copy(descriptor, bytes, 0, bytes.Length);
            return new RawSecurityDescriptor(bytes, 0).GetSddlForm(AccessControlSections.Owner | AccessControlSections.Access);
        }
        finally { LocalFree(descriptor); }
    }

    static string ActualResolvedParent(SafeFileHandle child)
    {
        byte[] info = new byte[131072];
        BitConverter.GetBytes(3u).CopyTo(info, 0); // GET_VIRTUAL_DISK_INFO_PARENT_LOCATION
        uint length = (uint)info.Length;
        Check(GetVirtualDiskInformation(child, ref length, info, out uint used), "Read provider-resolved parent");
        Require(used >= 16 && used <= info.Length && BitConverter.ToUInt32(info, 8) == 1,
            "An actual resolved VHDX parent is required");
        string value = Encoding.Unicode.GetString(info, 12, checked((int)used - 12)).Split('\0')[0];
        if (value.StartsWith(@"\\?\", StringComparison.Ordinal)) value = value.Substring(4);
        return SnapshotPath(value);
    }

    static string ObserveSnapshotLogicalDisk(string path, string parent, string uuid, long expectedBytes)
    {
        var storage = new VirtualStorageType { DeviceId = 3, VendorId = MicrosoftProvider };
        var open = new OpenVirtualDiskParameters { Version = 1 };
        Check(OpenVirtualDisk(ref storage, path, AttachReadOnlyAccess | GetInfoAccess, 0,
            ref open, out var attachment), "Open complete selected VHDX chain");
        bool entered = false;
        try
        {
            using (attachment)
            {
                uint kind = BitConverter.ToUInt32(VirtualInformation(attachment, 7, 12), 8);
                Require(parent == null ? kind == 3 : kind == 4 &&
                    string.Equals(ActualResolvedParent(attachment), parent, StringComparison.OrdinalIgnoreCase),
                    "Unexpected VHDX type or provider-resolved parent");
                Require(!IsLoaded(attachment), "A host disk attachment already exists");
                var parameters = new AttachVirtualDiskParameters { Version = 1 };
                entered = true;
                Check(AttachVirtualDisk(attachment, IntPtr.Zero, AttachReadOnly | AttachNoDriveLetter, 0,
                    ref parameters, IntPtr.Zero), "Attach selected logical disk read-only");
                string device = PhysicalPath(attachment);
                var match = Regex.Match(device, @"\A\\\\\.\\PhysicalDrive([0-9]{1,8})\z");
                Require(match.Success, "Unexpected attached physical disk path");
                uint number = uint.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture);
                using var raw = OpenDevicePath(device, ReadData, ShareRead | ShareWrite, 0);
                var protection = AssertReadOnlyDevice(raw, number);
                var geometry = new byte[256];
                QueryDevice(raw, DiskGeometryEx, geometry, 32);
                int sector = BitConverter.ToInt32(geometry, 20);
                var virtualSize = VirtualInformation(attachment, 1, 32);
                Require((sector == 512 || sector == 4096) && expectedBytes % sector == 0 &&
                    BitConverter.ToInt64(geometry, 24) == expectedBytes &&
                    BitConverter.ToInt64(virtualSize, 8) == expectedBytes &&
                    BitConverter.ToInt32(virtualSize, 28) == sector, "Unexpected logical capacity or sector size");
                void checkFilesystem()
                {
                    if (uuid == null) return; // The selected OS commitment covers its entire partitioned disk.
                    var extent = LinuxExtent(raw, expectedBytes, sector);
                    Require(extent.Offset == 0 && extent.Number == 0 && extent.Length == expectedBytes &&
                        Ext4Uuid(ReadAlignedWindow(raw, 1024, 1024, 0, expectedBytes, sector)) == uuid,
                        "Unexpected whole-disk ext4 or filesystem identity");
                }
                checkFilesystem();
                Require(SetFilePointerEx(raw, 0, out long start, 0) && start == 0, "Cannot seek native logical view");
                const int chunk = 4 * 1024 * 1024;
                var buffer = new byte[chunk];
                var aligned = VirtualAlloc(IntPtr.Zero, (UIntPtr)chunk, 0x3000, 4);
                if (aligned == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                using var digest = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
                try
                {
                    for (long remaining = expectedBytes; remaining > 0;)
                    {
                        int length = (int)Math.Min(chunk, remaining);
                        Require(ReadFile(raw, aligned, length, out int received, IntPtr.Zero) && received == length,
                            "Incomplete native logical read");
                        Marshal.Copy(aligned, buffer, 0, length);
                        digest.AppendData(buffer, 0, length);
                        remaining -= length;
                    }
                }
                finally
                {
                    CryptographicOperations.ZeroMemory(buffer);
                    if (!VirtualFree(aligned, UIntPtr.Zero, 0x8000)) throw new System.ComponentModel.Win32Exception();
                }
                Require(protection == AssertReadOnlyDevice(raw, number) && IsLoaded(attachment) &&
                    PhysicalPath(attachment) == device,
                    "Native disk protection, attachment or extent changed");
                checkFilesystem();
                return Convert.ToHexString(digest.GetHashAndReset()).ToLowerInvariant();
            }
        }
        finally { if (entered) AssertUnattached(path); }
    }

    static void WriteSnapshotRecord(string path, object record, string sid)
    {
        var permissions = new FileSecurity();
        permissions.SetSecurityDescriptorSddlForm("O:"+sid+"D:P(A;;FA;;;SY)(A;;FA;;;"+sid+")");
        using var file = FileSystemAclExtensions.Create(new FileInfo(path), FileMode.CreateNew,
            FileSystemRights.FullControl, FileShare.None, 4096, FileOptions.WriteThrough, permissions);
        file.Write(JsonSerializer.SerializeToUtf8Bytes(record));
        file.WriteByte(10);
        file.Flush(true);
    }

    // Members are leaf first, parent second. Each immutable whole-file commitment already
    // covers the native metadata. The provider's resolved parent is separately joined by path
    // while both named files and their directory ancestry remain held against mutation.
    public static IDictionary MaterializeResolvedData(byte[] selectionBytes, string selectionSha256,
        Func<string,string,bool> assertCurrentStorageAuthority)
        => MaterializeResolvedDisk(selectionBytes, selectionSha256, assertCurrentStorageAuthority, operatingSystem: false);

    public static IDictionary MaterializeResolvedOperatingSystem(byte[] selectionBytes, string selectionSha256,
        Func<string,string,bool> assertCurrentStorageAuthority)
        => MaterializeResolvedDisk(selectionBytes, selectionSha256, assertCurrentStorageAuthority, operatingSystem: true);

    static IDictionary MaterializeResolvedDisk(byte[] selectionBytes, string selectionSha256,
        Func<string,string,bool> assertCurrentStorageAuthority, bool operatingSystem)
    {
        Require(selectionBytes != null && selectionBytes.Length > 0 && selectionBytes.Length <= 65536 &&
            SnapshotHash(selectionBytes) == selectionSha256 && assertCurrentStorageAuthority != null,
            "Authenticated bounded storage selection required");
        using var json = JsonDocument.Parse(selectionBytes);
        var s = json.RootElement;
        var fields = new List<string> { "version","purpose","operationId","principalSid","sourceSnapshotReceiptSha256",
            "stagingCustodyReceiptSha256","destinationDirectory","destinationDirectoryIdentity","logicalBytes","members" };
        if (!operatingSystem) fields.Add("filesystemUuid");
        SnapshotFields(s, fields.ToArray());
        string value(string key) => s.GetProperty(key).GetString();
        string operation = value("operationId");
        string uuid = operatingSystem ? null : value("filesystemUuid");
        string purpose = operatingSystem ? "gaia-native-resolved-os-snapshot-v1" : "gaia-native-resolved-data-snapshot-v1";
        Require(s.GetProperty("version").GetInt32() == 1 && value("purpose") == purpose &&
            Guid.TryParseExact(operation,"D",out var op) && op != Guid.Empty && op.ToString("D") == operation &&
            (operatingSystem || (Guid.TryParseExact(uuid,"D",out var fs) && fs != Guid.Empty && fs.ToString("D") == uuid)) &&
            Regex.IsMatch(value("sourceSnapshotReceiptSha256"), @"\A[0-9a-f]{64}\z") &&
            Regex.IsMatch(value("stagingCustodyReceiptSha256"), @"\A[0-9a-f]{64}\z"), "Invalid storage selection");
        long bytes = long.Parse(value("logicalBytes"), NumberStyles.None, CultureInfo.InvariantCulture);
        Require(bytes > 0 && bytes <= 1L << 40, "Unsupported logical extent");
        using var identity = WindowsIdentity.GetCurrent();
        string sid = identity.User.Value;
        Require(value("principalSid") == sid, "Wrong selected Windows principal");
        void authority() => Require(assertCurrentStorageAuthority(selectionSha256,operation), "Storage authority no longer current");
        authority();
        using var held = new SnapshotHeld();
        string destination = SnapshotPath(value("destinationDirectory"));
        var directory = held.Directory(destination);
        var directoryId = Identity(directory);
        AssertNtfs(directory, directoryId.VolumeSerial);
        Require(directoryId.Key == value("destinationDirectoryIdentity"), "Different staging directory");
        var trusted = new HashSet<string>(StringComparer.Ordinal) { sid, "S-1-5-18", "S-1-5-32-544" };
        byte[] stagingAcl = ReadPrivateAcl(directory, trusted, true);
        string prefix = Path.Join(destination, operation);
        string standalone = prefix + ".standalone.vhdx";
        using (var entries = System.IO.Directory.EnumerateFileSystemEntries(destination).GetEnumerator())
            Require(!entries.MoveNext(), "A fresh, empty, independently protected staging directory is required");
        var members = s.GetProperty("members");
        Require(members.GetArrayLength() == 2, "Expected exactly the selected leaf and its standalone DATA parent");
        var files = new FileStream[2];
        var paths = new string[2];
        var physical = new FileIdentity[2];
        for (int i=0; i<2; i++)
        {
            var m=members[i];
            SnapshotFields(m, "path","identity","bytes","sha256","ownerAccessSddl");
            string path=SnapshotPath(m.GetProperty("path").GetString());
            string extension = Path.GetExtension(path);
            Require(extension.Equals(".vhdx", StringComparison.OrdinalIgnoreCase) ||
                (i == 0 && extension.Equals(".avhdx", StringComparison.OrdinalIgnoreCase)),
                "Unexpected DATA snapshot filename");
            paths[i]=path;
            files[i]=held.File(path);
            var h=files[i].SafeFileHandle;
            physical[i]=Identity(h);
            Require(physical[i].Key == m.GetProperty("identity").GetString() &&
                physical[i].Bytes.ToString(CultureInfo.InvariantCulture) == m.GetProperty("bytes").GetString() &&
                SnapshotOwnerAccess(h) == m.GetProperty("ownerAccessSddl").GetString() &&
                Convert.ToHexString(SHA256.HashData(files[i])).ToLowerInvariant() == m.GetProperty("sha256").GetString(),
                "Selected DATA member identity, access or bytes differ");
        }
        Require(physical[0].Key != physical[1].Key, "Originals must be distinct");
        using (var p=OpenVhd(paths[1],GetInfoAccess))
        {
            uint kind=BitConverter.ToUInt32(VirtualInformation(p,7,12),8);
            Require((kind==2 || kind==3) && !IsLoaded(p), "Expected a detached, standalone base");
        }
        Require(!File.Exists(standalone) && !File.Exists(prefix+".intent.json") && !File.Exists(prefix+".result.json"),
            "Existing snapshot or operation record requires reconciliation");
        authority();
        // A read-only virtual-disk attachment is itself a host effect. Journal it before entry.
        WriteSnapshotRecord(prefix+".intent.json",new { operationId=operation, selectionSha256 },sid);
        string logical = ObserveSnapshotLogicalDisk(paths[0], paths[1], uuid, bytes);
        authority();
        var newAcl = new RawSecurityDescriptor("O:"+sid+"D:P(A;;FA;;;SY)(A;;FA;;;"+sid+")");
        var binary = new byte[newAcl.BinaryLength];
        newAcl.GetBinaryForm(binary,0);
        var provider=new VirtualStorageType { DeviceId=3, VendorId=MicrosoftProvider };
        var clone=new CloneParameters { Version=2, V2=new CloneV2 { SourcePath=paths[0], SourceType=provider } };
        uint error=CreateVirtualDisk(ref provider,standalone,0,binary,0,0,ref clone,IntPtr.Zero,out var created);
        try { Check(error,"Create new parentless DATA snapshot with protected DACL"); }
        finally { created?.Dispose(); }
        using var copy=held.File(standalone);
        var copied=Identity(copy.SafeFileHandle);
        Require(copied.Key != physical[0].Key && copied.Key != physical[1].Key &&
            SnapshotOwnerAccess(copy.SafeFileHandle) == newAcl.GetSddlForm(AccessControlSections.Owner|AccessControlSections.Access),
            "Independent new snapshot identity or creation-time DACL differs");
        string storageHash=Convert.ToHexString(SHA256.HashData(copy)).ToLowerInvariant();
        string verified = ObserveSnapshotLogicalDisk(standalone, null, uuid, bytes);
        Require(logical==verified, "Standalone logical DATA hash differs");
        for(int i=0;i<2;i++)
        {
            var h=files[i].SafeFileHandle;
            AssertFinalPath(h,paths[i]);
            Require(Identity(h).SameFile(physical[i]) && SnapshotOwnerAccess(h)==members[i].GetProperty("ownerAccessSddl").GetString(),
                "Source custody changed");
        }
        AssertFinalPath(copy.SafeFileHandle,standalone);
        Require(Identity(copy.SafeFileHandle).SameFile(copied) &&
            SnapshotOwnerAccess(copy.SafeFileHandle)==newAcl.GetSddlForm(AccessControlSections.Owner|AccessControlSections.Access) &&
            stagingAcl.AsSpan().SequenceEqual(ReadPrivateAcl(directory,trusted,true)), "Snapshot custody changed");
        authority();
        var result=new Hashtable {
            ["version"]=1,["purpose"]=operatingSystem ? "gaia-native-resolved-os-snapshot-result-v1" : "gaia-native-resolved-data-snapshot-result-v1",["operationId"]=operation,
            ["selectionSha256"]=selectionSha256,["sourceSnapshotReceiptSha256"]=value("sourceSnapshotReceiptSha256"),
            ["stagingCustodyReceiptSha256"]=value("stagingCustodyReceiptSha256"),["plaintextSha256"]=logical,
            ["logicalBytes"]=value("logicalBytes"),["path"]=standalone,
            ["identity"]=copied.Key,["containerBytes"]=copied.Bytes.ToString(CultureInfo.InvariantCulture),
            ["containerSha256"]=storageHash,["attachmentClosed"]=true,["startupAuthorized"]=false };
        if (!operatingSystem) result["filesystemUuid"] = uuid;
        WriteSnapshotRecord(prefix+".result.json",result,sid);
        return result;
    }
}
