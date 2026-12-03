using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.Globalization;
using System.IO;
using System.Runtime.ExceptionServices;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

public static partial class GaiaProtectedVhdxExt4
{
    const uint ReadData = 0x80000000, ReadAttributes = 0x80;
    const uint ReadControl = 0x00020000, ListDirectory = 1;
    const uint ShareRead = 1, ShareWrite = 2, OpenExisting = 3;
    const uint BackupSemantics = 0x02000000, OpenReparsePoint = 0x00200000;
    const uint AttachReadOnlyAccess = 0x00010000, GetInfoAccess = 0x00080000;
    const uint OpenNoParents = 1, AttachReadOnly = 1, AttachNoDriveLetter = 2;
    const uint DiskGeometryEx = 0x000700a0, DiskLayoutEx = 0x00070050, DiskAttributes = 0x000700f0;
    const uint DiskIsWritable = 0x00070024, StorageDeviceNumber = 0x002d1080;
    const int ErrorWriteProtect = 19;
    const int SuperblockLength = 1024;
    const int MaxPartitionCount = 128, LayoutHeaderLength = 48, PartitionRecordLength = 144;
    static readonly Guid MicrosoftProvider = new Guid("ec984aec-a0f9-47e9-901f-71415a66345b");
    static readonly Guid LinuxFilesystem = new Guid("0fc63daf-8483-4772-8e79-3d69d8477de4");

    [StructLayout(LayoutKind.Sequential)]
    struct VirtualStorageType { public uint DeviceId; public Guid VendorId; }

    [StructLayout(LayoutKind.Sequential, Size = 48)]
    struct OpenVirtualDiskParameters { public uint Version, ReadWriteDepth; }

    [StructLayout(LayoutKind.Sequential)]
    struct AttachVirtualDiskParameters { public uint Version, Reserved; }

    [StructLayout(LayoutKind.Sequential)]
    struct FileIdentity
    {
        public uint Attributes, CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh;
        public uint VolumeSerial, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        public string Key => FormattableString.Invariant($"{VolumeSerial:x8}:{IndexHigh:x8}{IndexLow:x8}");
        public long Bytes => checked((long)(((ulong)SizeHigh << 32) | SizeLow));
        public bool SameFile(FileIdentity other) =>
            Key == other.Key && Attributes == other.Attributes && Links == other.Links &&
            CreationLow == other.CreationLow && CreationHigh == other.CreationHigh &&
            WriteLow == other.WriteLow && WriteHigh == other.WriteHigh && Bytes == other.Bytes;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern SafeFileHandle CreateFileW(string path, uint access, uint sharing, IntPtr security,
        uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern uint GetFinalPathNameByHandleW(SafeFileHandle file, StringBuilder path, uint capacity, uint flags);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileIdentity identity);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool GetVolumeInformationByHandleW(SafeFileHandle file, IntPtr volumeName, uint volumeNameCapacity,
        out uint volumeSerial, out uint componentLength, out uint flags, StringBuilder filesystem, uint capacity);

    [DllImport("advapi32.dll", ExactSpelling = true)]
    static extern uint GetSecurityInfo(SafeFileHandle file, uint objectType, uint information,
        IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl, out IntPtr descriptor);

    [DllImport("advapi32.dll", ExactSpelling = true)]
    static extern uint GetSecurityDescriptorLength(IntPtr descriptor);

    [DllImport("kernel32.dll", ExactSpelling = true)]
    static extern IntPtr LocalFree(IntPtr memory);

    [DllImport("virtdisk.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern uint OpenVirtualDisk(ref VirtualStorageType storage, string path, uint access,
        uint flags, ref OpenVirtualDiskParameters parameters, out SafeFileHandle virtualDisk);

    [DllImport("virtdisk.dll", ExactSpelling = true)]
    static extern uint AttachVirtualDisk(SafeFileHandle virtualDisk, IntPtr security, uint flags,
        uint providerFlags, ref AttachVirtualDiskParameters parameters, IntPtr overlapped);

    [DllImport("virtdisk.dll", ExactSpelling = true)]
    static extern uint GetVirtualDiskInformation(SafeFileHandle virtualDisk, ref uint size, byte[] information,
        out uint used);

    [DllImport("virtdisk.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern uint GetVirtualDiskPhysicalPath(SafeFileHandle virtualDisk, ref uint bytes, StringBuilder path);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool DeviceIoControl(SafeFileHandle device, uint control, IntPtr input, int inputBytes,
        byte[] output, int outputBytes, out int used, IntPtr overlapped);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool SetFilePointerEx(SafeFileHandle device, long offset, out long moved, uint origin);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool ReadFile(SafeFileHandle device, IntPtr buffer, int bytes, out int used, IntPtr overlapped);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr VirtualAlloc(IntPtr address, UIntPtr size, uint allocation, uint protection);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool VirtualFree(IntPtr address, UIntPtr size, uint freeType);

    static void Require(bool condition, string message)
    {
        if (!condition) throw new InvalidDataException(message);
    }

    static void Check(uint status, string action)
    {
        if (status != 0)
            throw new Win32Exception(unchecked((int)status), FormattableString.Invariant($"{action} failed (0x{status:x8})"));
    }

    static SafeFileHandle OpenDevicePath(string path, uint access, uint sharing, uint flags)
    {
        var file = CreateFileW(path, access, sharing, IntPtr.Zero, OpenExisting, flags, IntPtr.Zero);
        if (!file.IsInvalid) return file;
        int error = Marshal.GetLastWin32Error();
        file.Dispose();
        throw new Win32Exception(error, $"Open of selected path failed ({error})");
    }

    static FileIdentity Identity(SafeFileHandle file)
    {
        if (!GetFileInformationByHandle(file, out var identity))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        return identity;
    }

    static void AssertFinalPath(SafeFileHandle file, string path)
    {
        var result = new StringBuilder(1024);
        uint size = GetFinalPathNameByHandleW(file, result, (uint)result.Capacity, 0);
        Require(size > 0 && size < (uint)result.Capacity &&
            string.Equals(result.ToString(), @"\\?\" + path, StringComparison.OrdinalIgnoreCase),
            "Held path is not the exact local path");
    }

    static void AssertNtfs(SafeFileHandle file, uint expectedSerial)
    {
        var name = new StringBuilder(64);
        if (!GetVolumeInformationByHandleW(file, IntPtr.Zero, 0, out uint serial, out _, out uint flags,
            name, (uint)name.Capacity))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        Require(serial == expectedSerial && name.ToString() == "NTFS" && (flags & 0x08) != 0,
            "The held copy must be on its exact NTFS volume with persistent ACLs");
    }

    static byte[] ReadPrivateAcl(SafeFileHandle file, HashSet<string> allowedSids, bool protectedDirectory)
    {
        Check(GetSecurityInfo(file, 1, 5, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero,
            out var descriptor), "GetSecurityInfo for held copy object");
        try
        {
            Require(descriptor != IntPtr.Zero, "A held security descriptor is required");
            uint length = GetSecurityDescriptorLength(descriptor);
            Require(length >= 20 && length <= 65556, "Bounded held security descriptor required");
            var raw = new byte[checked((int)length)];
            Marshal.Copy(descriptor, raw, 0, raw.Length);
            var security = new RawSecurityDescriptor(raw, 0);
            var flags = security.ControlFlags;
            var dacl = security.DiscretionaryAcl;
            Require(security.Owner != null && allowedSids.Contains(security.Owner.Value) &&
                (flags & ControlFlags.DiscretionaryAclPresent) != 0 && dacl != null && dacl.Count > 0 &&
                (!protectedDirectory || (flags & ControlFlags.DiscretionaryAclProtected) != 0),
                "A present, non-null, nonempty protected DACL and trusted owner are required");
            foreach (GenericAce entry in dacl)
            {
                var ace = entry as CommonAce;
                Require(ace != null && !ace.IsCallback &&
                    (ace.AceQualifier == AceQualifier.AccessDenied ||
                        ace.AceQualifier == AceQualifier.AccessAllowed && allowedSids.Contains(ace.SecurityIdentifier.Value)),
                    "Only ordinary ACEs allowing the operator, SYSTEM or Administrators are supported");
            }
            return raw;
        }
        finally
        {
            if (descriptor != IntPtr.Zero) LocalFree(descriptor);
        }
    }

    static void AssertAncestor(SafeFileHandle directory, string path)
    {
        Require((Identity(directory).Attributes & 0x410) == 0x10, "Reparse or non-directory copy ancestor refused");
        AssertFinalPath(directory, path);
    }

    static void AssertCopyCustody(List<(SafeFileHandle Handle, string Path)> ancestors,
        SafeFileHandle file, string path, FileIdentity original, HashSet<string> allowedSids,
        byte[] originalDirectoryAcl, byte[] originalCopyAcl)
    {
        foreach (var ancestor in ancestors) AssertAncestor(ancestor.Handle, ancestor.Path);
        AssertFinalPath(file, path);
        Require(Identity(file).SameFile(original), "Protected copy identity changed during inspection");
        Require(originalDirectoryAcl.AsSpan().SequenceEqual(
            ReadPrivateAcl(ancestors[ancestors.Count - 1].Handle, allowedSids, true)) &&
            originalCopyAcl.AsSpan().SequenceEqual(ReadPrivateAcl(file, allowedSids, false)),
            "Held directory or copy ACL changed during inspection");
    }

    static SafeFileHandle OpenVhd(string path, uint access)
    {
        var storage = new VirtualStorageType { DeviceId = 3, VendorId = MicrosoftProvider };
        var parameters = new OpenVirtualDiskParameters { Version = 1, ReadWriteDepth = 0 };
        Check(OpenVirtualDisk(ref storage, path, access, OpenNoParents, ref parameters, out var handle), "OpenVirtualDisk");
        Require(!handle.IsInvalid, "Valid original virtual-disk handle required");
        return handle;
    }

    static byte[] VirtualInformation(SafeFileHandle handle, uint version, int minimum)
    {
        var information = new byte[512];
        BitConverter.GetBytes(version).CopyTo(information, 0);
        uint size = (uint)information.Length;
        Check(GetVirtualDiskInformation(handle, ref size, information, out uint used), $"GetVirtualDiskInformation({version})");
        Require(size >= minimum && (used == 0 || used >= minimum) &&
            BitConverter.ToUInt32(information, 0) == version, "Incomplete virtual-disk information");
        return information;
    }

    static bool IsLoaded(SafeFileHandle handle) => BitConverter.ToUInt32(VirtualInformation(handle, 13, 12), 8) != 0;

    static string PhysicalPath(SafeFileHandle handle)
    {
        var path = new StringBuilder(256);
        uint bytes = checked((uint)(path.Capacity * sizeof(char)));
        Check(GetVirtualDiskPhysicalPath(handle, ref bytes, path), "GetVirtualDiskPhysicalPath");
        return path.ToString();
    }

    static int QueryDevice(SafeFileHandle handle, uint control, byte[] output, int minimum)
    {
        if (!DeviceIoControl(handle, control, IntPtr.Zero, 0, output, output.Length, out int used, IntPtr.Zero))
            throw new Win32Exception(Marshal.GetLastWin32Error(), $"Read-only disk query 0x{control:x} failed");
        Require(used >= minimum && used <= output.Length, "Incomplete raw device response");
        return used;
    }

    static (uint PolicyVersion, ulong PolicyFlags, int WriteProtectionStatus) AssertReadOnlyDevice(
        SafeFileHandle handle, uint number)
    {
        var identity = new byte[12];
        QueryDevice(handle, StorageDeviceNumber, identity, identity.Length);
        Require(BitConverter.ToUInt32(identity, 0) == 7 && BitConverter.ToUInt32(identity, 4) == number &&
            (BitConverter.ToUInt32(identity, 8) == 0 || BitConverter.ToUInt32(identity, 8) == uint.MaxValue),
            "Held whole physical disk identity differs");
        // Disk attributes describe Windows disk policy. The attachment flags and the
        // held device's native write-protection status establish read-only access.
        var attributes = new byte[16];
        QueryDevice(handle, DiskAttributes, attributes, attributes.Length);
        uint version = BitConverter.ToUInt32(attributes, 0);
        ulong flags = BitConverter.ToUInt64(attributes, 8);
        bool writable = DeviceIoControl(handle, DiskIsWritable, IntPtr.Zero, 0, null, 0, out int used, IntPtr.Zero);
        int status = writable ? 0 : Marshal.GetLastWin32Error();
        Require(!writable && status == ErrorWriteProtect && used == 0,
            $"Native write protection not established (Win32 status {status}, disk-policy version {version}, flags 0x{flags:x16})");
        return (version, flags, status);
    }

    static (string Style, long Offset, long Length, uint Number) LinuxExtent(SafeFileHandle handle, long diskBytes, int sector)
    {
        var layout = new byte[LayoutHeaderLength + MaxPartitionCount * PartitionRecordLength];
        int used = QueryDevice(handle, DiskLayoutEx, layout, LayoutHeaderLength);
        uint style = BitConverter.ToUInt32(layout, 0), count = BitConverter.ToUInt32(layout, 4);
        if (style == 0 || style == 2)
        {
            Require(count == 0, "A whole-disk filesystem must have no Windows partition entries");
            AssertNoPartitionMetadata(handle, diskBytes, sector);
            return ("RAW", 0, diskBytes, 0);
        }
        Require(style == 1 && count > 0 && count <= MaxPartitionCount &&
            used >= LayoutHeaderLength + count * PartitionRecordLength, "Only bounded GPT or whole-disk RAW is supported");
        (long Offset, long Length, uint Number)? selected = null;
        for (int index = 0; index < count; index++)
        {
            int row = LayoutHeaderLength + index * PartitionRecordLength;
            Require(BitConverter.ToUInt32(layout, row) == 1, "Non-GPT partition in the GPT layout");
            if (new Guid(layout.AsSpan(row + 32, 16)) != LinuxFilesystem) continue;
            long offset = BitConverter.ToInt64(layout, row + 8), length = BitConverter.ToInt64(layout, row + 16);
            uint number = BitConverter.ToUInt32(layout, row + 24);
            Require(selected == null && number != 0 && offset > 0 && offset % sector == 0 &&
                length >= 2048 && length % sector == 0 && offset < diskBytes && length <= diskBytes - offset,
                "Exactly one sane GPT Linux filesystem partition required");
            selected = (offset, length, number);
        }
        Require(selected.HasValue, "Exactly one GPT Linux filesystem partition required");
        var extent = selected.Value;
        return ("GPT", extent.Offset, extent.Length, extent.Number);
    }

    static void AssertNoPartitionMetadata(SafeFileHandle device, long diskBytes, int sector)
    {
        Require(diskBytes >= 3L * sector, "Whole-disk partition header locations must be distinct");
        // A genuine unpartitioned ext4 device leaves the legacy MBR region empty.
        var legacy = ReadAlignedWindow(device, 0, 512, 0, diskBytes, sector);
        Require(legacy.AsSpan().IndexOfAnyExcept((byte)0) < 0, "MBR signature, partition entries or ambiguous boot data");
        long lastLba = diskBytes / sector - 1;
        var primary = ReadAlignedWindow(device, sector, 92, 0, diskBytes, sector);
        var backup = ReadAlignedWindow(device, diskBytes - sector, 92, 0, diskBytes, sector);
        Require(!PossiblyGptHeader(primary, 1, lastLba, sector) && !PossiblyGptHeader(backup, lastLba, 1, sector),
            "Primary, backup or ambiguous GPT header found on whole-disk candidate");
    }

    static bool PossiblyGptHeader(byte[] header, long selfLba, long otherLba, int sector)
    {
        if (header.AsSpan(0, 8).SequenceEqual("EFI PART"u8)) return true;
        uint size = BitConverter.ToUInt32(header, 12);
        return BitConverter.ToUInt32(header, 8) == 0x00010000 && size >= 92 && size <= sector &&
            BitConverter.ToInt64(header, 24) == selfLba && BitConverter.ToInt64(header, 32) == otherLba;
    }

    static byte[] ReadAlignedWindow(SafeFileHandle device, long offset, int length,
        long extentOffset, long extentLength, int sector)
    {
        int skip = (int)(offset % sector);
        long start = offset - skip;
        int bytes = (skip + length + sector - 1) / sector * sector;
        Require(length > 0 && length <= SuperblockLength && start >= extentOffset &&
            start - extentOffset <= extentLength && bytes <= extentLength - (start - extentOffset),
            "The bounded aligned read falls outside the selected extent");
        var aligned = VirtualAlloc(IntPtr.Zero, (UIntPtr)bytes, 0x3000, 4);
        if (aligned == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        try
        {
            if (!SetFilePointerEx(device, start, out long moved, 0) || moved != start ||
                !ReadFile(device, aligned, bytes, out int obtained, IntPtr.Zero) || obtained != bytes)
                throw new IOException("Exact bounded native disk read did not complete");
            var result = new byte[length];
            Marshal.Copy(IntPtr.Add(aligned, skip), result, 0, result.Length);
            return result;
        }
        finally
        {
            if (!VirtualFree(aligned, UIntPtr.Zero, 0x8000))
                throw new Win32Exception(Marshal.GetLastWin32Error());
        }
    }

    static string Ext4Uuid(byte[] block)
    {
        Require(block[56] == 0x53 && block[57] == 0xef && (BitConverter.ToUInt32(block, 96) & 0x40) != 0,
            "A recognized extent-enabled ext4 superblock is required");
        string uuid = Convert.ToHexString(block.AsSpan(104, 16)).ToLowerInvariant();
        Require(uuid != new string('0', 32), "Nonzero ext4 UUID required");
        return Guid.ParseExact(uuid, "N").ToString("D");
    }

    static IDictionary ObserveAttached(SafeFileHandle attachment)
    {
        Require(IsLoaded(attachment), "Own attachment was not observed");
        string path = PhysicalPath(attachment);
        var match = Regex.Match(path, @"^\\\\\.\\PhysicalDrive([0-9]{1,8})$", RegexOptions.CultureInvariant);
        Require(match.Success && uint.TryParse(match.Groups[1].Value, NumberStyles.None,
            CultureInfo.InvariantCulture, out _), "Unexpected physical path for the owned attachment");
        uint number = uint.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture);
        using var raw = OpenDevicePath(path, ReadData, ShareRead | ShareWrite, 0);
        var nativeProtection = AssertReadOnlyDevice(raw, number);
        var geometry = new byte[256];
        QueryDevice(raw, DiskGeometryEx, geometry, 32);
        int sector = BitConverter.ToInt32(geometry, 20);
        long diskBytes = BitConverter.ToInt64(geometry, 24);
        var virtualSize = VirtualInformation(attachment, 1, 32);
        Require((sector == 512 || sector == 4096) && diskBytes > 0 && diskBytes % sector == 0 &&
            BitConverter.ToInt64(virtualSize, 8) == diskBytes && BitConverter.ToInt32(virtualSize, 28) == sector,
            "Virtual and raw disk size/sector identities differ");
        var extent = LinuxExtent(raw, diskBytes, sector);
        byte[] superblock = ReadAlignedWindow(raw, checked(extent.Offset + SuperblockLength),
            SuperblockLength, extent.Offset, extent.Length, sector);
        string uuid = Ext4Uuid(superblock);
        Require(AssertReadOnlyDevice(raw, number) == nativeProtection, "Raw disk policy or write protection changed");
        Require(IsLoaded(attachment) && PhysicalPath(attachment) == path && LinuxExtent(raw, diskBytes, sector) == extent,
            "Own read-only attachment or partition extent changed");
        return new Hashtable
        {
            ["diskNumber"] = number,
            ["attachmentFlags"] = AttachReadOnly | AttachNoDriveLetter,
            ["diskPolicyVersion"] = nativeProtection.PolicyVersion,
            ["diskPolicyFlags"] = FormattableString.Invariant($"0x{nativeProtection.PolicyFlags:x16}"),
            ["writeProtectionWin32Status"] = nativeProtection.WriteProtectionStatus,
            ["virtualBytes"] = diskBytes,
            ["logicalSectorBytes"] = sector,
            ["partitionStyle"] = extent.Style,
            ["partitionNumber"] = extent.Number,
            ["filesystemOffsetBytes"] = extent.Offset,
            ["filesystemExtentBytes"] = extent.Length,
            ["filesystemUuid"] = uuid,
            ["superblockSha256"] = Convert.ToHexString(SHA256.HashData(superblock)).ToLowerInvariant()
        };
    }

    static void AssertUnattached(string copyPath)
    {
        using var check = OpenVhd(copyPath, GetInfoAccess);
        Require(!IsLoaded(check), "Another attachment exists or own attachment closure is uncertain");
    }

    static IDictionary InspectCopy(string copyPath)
    {
        bool attachEntered = false;
        IDictionary result = null;
        Exception first = null;
        try
        {
            using var attachment = OpenVhd(copyPath, AttachReadOnlyAccess | GetInfoAccess);
            var subtype = BitConverter.ToUInt32(VirtualInformation(attachment, 7, 12), 8);
            Require(subtype == 2 || subtype == 3, "Only parentless fixed or dynamic VHDX copies are supported");
            Require(!IsLoaded(attachment), "Copy already has a virtual-disk attachment");
            var parameters = new AttachVirtualDiskParameters { Version = 1 };
            attachEntered = true;
            Check(AttachVirtualDisk(attachment, IntPtr.Zero, AttachReadOnly | AttachNoDriveLetter, 0,
                ref parameters, IntPtr.Zero), "AttachVirtualDisk read-only");
            result = ObserveAttached(attachment);
        }
        catch (Exception error) { first = error; }

        if (attachEntered)
        {
            // An info-only owner is opened after the attaching owner has naturally closed.
            // Never detach an attachment that survived or belongs to another operator.
            try { AssertUnattached(copyPath); }
            catch (Exception check)
            {
                var cause = first == null ? check : new AggregateException(first, check);
                throw new IOException("Attachment settlement unknown; preserve the copy and inspect its original owner", cause);
            }
        }
        if (first != null) ExceptionDispatchInfo.Capture(first).Throw();
        return result;
    }

    public static IDictionary Read(string protectedRoot, string copyName, long expectedBytes,
        string expectedSha256, string[] excludedOriginals)
    {
        Require(OperatingSystem.IsWindows() && IntPtr.Size == 8 && BitConverter.IsLittleEndian,
            "A supported 64-bit Windows inspection operator is required");
        Require(Regex.IsMatch(protectedRoot, @"^[A-Za-z]:\\[^:]+$") &&
            string.Equals(Path.GetFullPath(protectedRoot), protectedRoot, StringComparison.OrdinalIgnoreCase) &&
            !protectedRoot.EndsWith('\\') && new DriveInfo(Path.GetPathRoot(protectedRoot)).DriveType == DriveType.Fixed,
            "Canonical protected local copy root required");
        Require(Regex.IsMatch(copyName, @"\A[A-Za-z0-9][A-Za-z0-9._-]{0,110}\.vhdx\z") &&
            expectedBytes > 0 && expectedBytes <= (1L << 40) &&
            Regex.IsMatch(expectedSha256, @"\A[0-9a-f]{64}\z"), "Bound exact VHDX copy commitment required");
        var excluded = new HashSet<string>(StringComparer.Ordinal);
        Require(excludedOriginals != null && excludedOriginals.Length > 0 && excludedOriginals.Length <= 16,
            "Independently supplied original-file exclusions required");
        foreach (string entry in excludedOriginals)
            Require(entry != null && Regex.IsMatch(entry, @"\A[0-9a-f]{8}:[0-9a-f]{16}\z") && excluded.Add(entry),
                "Canonical unique original-file exclusions required");

        using var operatorIdentity = WindowsIdentity.GetCurrent();
        Require(operatorIdentity.User != null, "Actual Windows operator SID required");
        var allowedSids = new HashSet<string>(StringComparer.Ordinal)
            { operatorIdentity.User.Value, "S-1-5-18", "S-1-5-32-544" };
        var directories = new List<(SafeFileHandle Handle, string Path)>();
        try
        {
            var path = Path.GetPathRoot(protectedRoot);
            foreach (var leaf in protectedRoot.Substring(path.Length).Split('\\'))
            {
                Require(Regex.IsMatch(leaf, @"\A[A-Za-z0-9][A-Za-z0-9 ._-]{0,127}\z") &&
                    !leaf.EndsWith('.') && !leaf.EndsWith(' '), "Canonical copy ancestry required");
                path = Path.Join(path, leaf);
                // A directory-list right makes the no-delete share effective for this held ancestor.
                uint access = ReadAttributes | ListDirectory;
                if (path.Equals(protectedRoot, StringComparison.OrdinalIgnoreCase)) access |= ReadControl;
                var directory = OpenDevicePath(path, access, ShareRead | ShareWrite, BackupSemantics | OpenReparsePoint);
                directories.Add((directory, path));
                AssertAncestor(directory, path);
            }
            var directoryAcl = ReadPrivateAcl(directories[directories.Count - 1].Handle, allowedSids, true);
            var copyPath = Path.Join(protectedRoot, copyName);
            using var held = OpenDevicePath(copyPath, ReadData, ShareRead, OpenReparsePoint);
            AssertFinalPath(held, copyPath);
            var initial = Identity(held);
            Require((initial.Attributes & 0x410) == 0 && initial.Links == 1 &&
                initial.Bytes == expectedBytes && !excluded.Contains(initial.Key),
                "Source original, hard-linked alias, unexpected length, or unsafe copy refused");
            AssertNtfs(held, initial.VolumeSerial);
            var copyAcl = ReadPrivateAcl(held, allowedSids, false);
            using var stream = new FileStream(held, FileAccess.Read, 65536, false);
            string actual = Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant();
            Require(stream.Position == expectedBytes && actual == expectedSha256,
                "Protected copy SHA-256 differs");
            AssertCopyCustody(directories, held, copyPath, initial, allowedSids, directoryAcl, copyAcl);
            var result = InspectCopy(copyPath);
            AssertCopyCustody(directories, held, copyPath, initial, allowedSids, directoryAcl, copyAcl);
            result["copyFileIdentity"] = initial.Key;
            result["copyBytes"] = expectedBytes;
            result["copySha256"] = actual;
            result["attachmentClosed"] = true;
            result["admitsRecovery"] = false;
            result["grantsAdmission"] = false;
            return result;
        }
        finally
        {
            for (int index = directories.Count - 1; index >= 0; index--) directories[index].Handle.Dispose();
        }
    }
}
