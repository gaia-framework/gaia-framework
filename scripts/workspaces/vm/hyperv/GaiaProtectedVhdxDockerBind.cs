public static partial class GaiaProtectedVhdxExt4
{
    const string DesktopLinuxPipe = "npipe:////./pipe/dockerDesktopLinuxEngine";
    const string InspectionRoot = "/inspection-input";
    const int ManifestLimit = 65536, ResultLimit = 8192, ErrorLimit = 65536, FirstRetirementLimit = 1024 * 1024;

    sealed class HeldBindFile : IDisposable
    {
        public string Path { get; }
        public SafeFileHandle Handle { get; }
        public FileIdentity Initial { get; }
        public byte[] Acl { get; }

        public HeldBindFile(string path, SafeFileHandle handle, FileIdentity initial, byte[] acl)
        {
            Path = path;
            Handle = handle;
            Initial = initial;
            Acl = acl;
        }

        public void Dispose() => Handle.Dispose();
    }

    // These handles use the same read-deny-write/delete and no-reparse rules as
    // the native ext4 observer. No virtual-disk attach API is used on this path.
    sealed class HeldBindDirectory : IDisposable
    {
        readonly List<(SafeFileHandle Handle, string Path)> ancestors = new();
        readonly HashSet<string> allowedSids;
        readonly byte[] directoryAcl;
        public string Path { get; }

        public HeldBindDirectory(string path, HashSet<string> allowedSids, bool privateDirectory = true)
        {
            Path = path;
            this.allowedSids = allowedSids;
            Require(Regex.IsMatch(path, @"\A[A-Za-z]:\\[^:]+\z") &&
                System.IO.Path.GetFullPath(path) == path && !path.EndsWith('\\') &&
                new DriveInfo(System.IO.Path.GetPathRoot(path)).DriveType == DriveType.Fixed,
                "Canonical private local NTFS directory required");
            try
            {
                var cursor = System.IO.Path.GetPathRoot(path);
                foreach (var name in path.Substring(cursor.Length).Split('\\'))
                {
                    Require(Regex.IsMatch(name, @"\A[A-Za-z0-9][A-Za-z0-9 ._-]{0,127}\z") &&
                        !name.EndsWith('.') && !name.EndsWith(' '), "Canonical local directory ancestry required");
                    cursor = System.IO.Path.Join(cursor, name);
                    uint access = ReadAttributes | ListDirectory;
                    if (privateDirectory && cursor == path) access |= ReadControl;
                    var handle = OpenDevicePath(cursor, access, ShareRead, BackupSemantics | OpenReparsePoint);
                    ancestors.Add((handle, cursor));
                    AssertAncestor(handle, cursor);
                }
                var held = ancestors[ancestors.Count - 1].Handle;
                AssertNtfs(held, Identity(held).VolumeSerial);
                if (privateDirectory) directoryAcl = ReadPrivateAcl(held, allowedSids, true);
            }
            catch
            {
                Dispose();
                throw;
            }
        }

        public HeldBindFile Open(string name, long bytes, string key, HashSet<string> excluded)
        {
            string path = System.IO.Path.Join(Path, name);
            var file = OpenDevicePath(path, ReadData, ShareRead, OpenReparsePoint);
            try
            {
                AssertFinalPath(file, path);
                var identity = Identity(file);
                Require((identity.Attributes & 0x410) == 0 && identity.Links == 1 && identity.Bytes > 0 &&
                    (key == null ? identity.Bytes <= bytes : identity.Key == key && identity.Bytes == bytes) &&
                    !excluded.Contains(identity.Key), "Selected file has an unsafe identity, length, or original-disk alias");
                AssertNtfs(file, identity.VolumeSerial);
                return new HeldBindFile(path, file, identity, ReadPrivateAcl(file, allowedSids, false));
            }
            catch
            {
                file.Dispose();
                throw;
            }
        }

        public void AssertCurrent(params HeldBindFile[] files)
        {
            if (files.Length == 0)
            {
                foreach (var row in ancestors) AssertAncestor(row.Handle, row.Path);
                if (directoryAcl != null)
                    Require(directoryAcl.AsSpan().SequenceEqual(ReadPrivateAcl(ancestors[ancestors.Count - 1].Handle,
                        allowedSids, true)), "Held private directory ACL changed");
            }
            foreach (var file in files)
                AssertCopyCustody(ancestors, file.Handle, file.Path, file.Initial, allowedSids, directoryAcl, file.Acl);
        }

        public void Dispose()
        {
            for (int index = ancestors.Count - 1; index >= 0; index--) ancestors[index].Handle.Dispose();
        }
    }

    static readonly Regex BindIdentity = new(@"\A[0-9a-f]{8}:[0-9a-f]{16}\z", RegexOptions.CultureInvariant);
    static readonly Regex BindHash = new(@"\A[0-9a-f]{64}\z", RegexOptions.CultureInvariant);

    public sealed class DockerBindResult
    {
        public int OriginalClientExitCode { get; }
        public string ContainerName { get; }
        public string Diagnostic { get; }
        public string InventoryJson { get; }

        internal DockerBindResult(int exitCode, string containerName, string diagnostic, string inventoryJson = null)
        {
            OriginalClientExitCode = exitCode;
            ContainerName = containerName;
            Diagnostic = diagnostic;
            InventoryJson = inventoryJson;
        }
    }

    public static DockerBindResult InspectDockerFileBinds(string directory, string approvalDirectory,
        string osId, long osBytes, string dataId, long dataBytes,
        string[] excludedOriginals, string manifestSha256, string dockerExeSha256, string imageId)
    {
        Require(OperatingSystem.IsWindows() && IntPtr.Size == 8 && BitConverter.IsLittleEndian,
            "A supported 64-bit Windows inspection operator is required");
        Require(BindIdentity.IsMatch(osId) && BindIdentity.IsMatch(dataId) && osId != dataId &&
            osBytes > 0 && dataBytes > 0 && osBytes <= (1L << 40) && dataBytes <= (1L << 40) &&
            osBytes + dataBytes <= (1L << 40) && BindHash.IsMatch(manifestSha256) && BindHash.IsMatch(dockerExeSha256) &&
            Regex.IsMatch(imageId, @"\Asha256:[0-9a-f]{64}\z"), "Exact separately approved copy and executable commitments required");
        Require(!string.Equals(directory, approvalDirectory, StringComparison.OrdinalIgnoreCase) &&
            !directory.StartsWith(approvalDirectory + "\\", StringComparison.OrdinalIgnoreCase) &&
            !approvalDirectory.StartsWith(directory + "\\", StringComparison.OrdinalIgnoreCase),
            "A separate approval directory is required outside the retained copy directory");
        var excluded = new HashSet<string>(StringComparer.Ordinal);
        Require(excludedOriginals != null && excludedOriginals.Length >= 2 && excludedOriginals.Length <= 16,
            "Independently approved original file exclusions required");
        foreach (var id in excludedOriginals)
            Require(id != null && BindIdentity.IsMatch(id) && excluded.Add(id), "Unique canonical original file exclusions required");

        using var operatorIdentity = WindowsIdentity.GetCurrent();
        Require(operatorIdentity.User != null, "Actual Windows operator SID required");
        var allowedSids = new HashSet<string>(StringComparer.Ordinal)
            { operatorIdentity.User.Value, "S-1-5-18", "S-1-5-32-544" };
        using var root = new HeldBindDirectory(directory, allowedSids);
        using var os = root.Open("os.vhdx", osBytes, osId, excluded);
        using var data = root.Open("data.vhdx", dataBytes, dataId, excluded);
        using var approval = new HeldBindDirectory(approvalDirectory, allowedSids);
        using var manifest = approval.Open("manifest.json", FirstRetirementLimit, null, excluded);
        using var manifestStream = new FileStream(manifest.Handle, FileAccess.Read);
        var manifestBytes = new byte[(int)manifest.Initial.Bytes];
        manifestStream.ReadExactly(manifestBytes);
        Require(manifestStream.ReadByte() == -1 && Digest(manifestBytes) == manifestSha256,
            "Protected manifest bytes differ");
        using var manifestJson = JsonDocument.Parse(manifestBytes);
        var selected = manifestJson.RootElement;
        int version = selected.GetProperty("version").GetInt32();
        Require((version == 1 ? manifestBytes.Length <= ManifestLimit :
                version == 2 && selected.GetProperty("frozenScope").ValueKind == JsonValueKind.Object) &&
            selected.GetProperty("purpose").GetString() == "gaia-local-native-offline-installation-inventory-windows-file-bind-v" + version &&
            selected.GetProperty("copyDirectory").GetString() == InspectionRoot, "Exact Windows file-bind manifest required");
        var approvedCopies = selected.GetProperty("copies");
        Require(approvedCopies.GetProperty("os").GetProperty("containerBytes").GetString() == osBytes.ToString(CultureInfo.InvariantCulture) &&
            approvedCopies.GetProperty("data").GetProperty("containerBytes").GetString() == dataBytes.ToString(CultureInfo.InvariantCulture),
            "Windows held copy lengths differ from the exact manifest");
        string inspectionId = selected.GetProperty("history").GetProperty("inspectionId").GetString();
        Require(Guid.TryParseExact(inspectionId, "D", out var parsedInspectionId) && parsedInspectionId != Guid.Empty && parsedInspectionId.ToString("D") == inspectionId,
            "Exact canonical inspection identity required");
        string containerName = "gaia-offline-inspection-" + inspectionId;

        using var dockerConfig = new HeldBindDirectory(Path.Join(approvalDirectory, "docker-cli"), allowedSids);
        AssertEmptyDockerConfig(dockerConfig.Path);
        var dockerBin = Path.Join(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            "Docker", "Docker", "resources", "bin");
        using var dockerParents = new HeldBindDirectory(dockerBin, allowedSids, false);
        var dockerPath = Path.Join(dockerBin, "docker.exe");
        using var docker = OpenDevicePath(dockerPath, ReadData, ShareRead, OpenReparsePoint);
        AssertFinalPath(docker, dockerPath);
        var dockerIdentity = Identity(docker);
        Require((dockerIdentity.Attributes & 0x410) == 0 && dockerIdentity.Links == 1 &&
            dockerIdentity.Bytes > 0 && dockerIdentity.Bytes <= 128 * 1024 * 1024, "Bounded single-link Docker Desktop CLI required");
        AssertNtfs(docker, dockerIdentity.VolumeSerial);
        using var dockerStream = new FileStream(docker, FileAccess.Read);
        Require(Convert.ToHexString(SHA256.HashData(dockerStream)).ToLowerInvariant() == dockerExeSha256,
            "Approved Docker Desktop CLI bytes differ");

        var start = new ProcessStartInfo
        {
            FileName = dockerPath,
            WorkingDirectory = dockerBin,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        start.Environment.Clear();
        var windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        start.Environment["SystemRoot"] = windows;
        start.Environment["WINDIR"] = windows;
        start.Environment["PATH"] = Environment.SystemDirectory;
        foreach (var argument in new[]
        {
            "--config", dockerConfig.Path, "--host", DesktopLinuxPipe, "run",
            "--pull=never", "--platform=linux/amd64", "--no-healthcheck", "--name", containerName,
            "--network=none", "--ipc=none", "--cgroupns=private", "--user=0:0", "--log-driver=none",
            "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
            "--cpus=2", "--memory=2g", "--memory-swap=2g", "--pids-limit=160",
            "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=512m,mode=1777",
            "--tmpfs", "/var/tmp:rw,noexec,nosuid,nodev,size=512m,mode=1777",
            "--tmpfs", "/run:rw,noexec,nosuid,nodev,size=256m,mode=755",
            "--env", "HOME=/tmp",
            "--mount", BindMount(os.Path, "os.vhdx"),
            "--mount", BindMount(data.Path, "data.vhdx"),
            "--mount", BindMount(manifest.Path, "manifest.json"),
            "--entrypoint", "/usr/bin/timeout", imageId,
            "--signal=TERM", "--kill-after=10s", "15m",
            "/usr/bin/python3", "-I", "/opt/gaia/read-local-native-installation.py",
            "--transport", "windows-file-bind", InspectionRoot + "/manifest.json", manifestSha256
        }) start.ArgumentList.Add(argument);

        root.AssertCurrent(os, data);
        approval.AssertCurrent(manifest);
        dockerConfig.AssertCurrent();
        dockerParents.AssertCurrent();
        AssertEmptyDockerConfig(dockerConfig.Path);
        AssertFinalPath(docker, dockerPath);
        Require(Identity(docker).SameFile(dockerIdentity), "Pinned Docker Desktop executable changed");
        var clock = Stopwatch.StartNew();
        using var process = Process.Start(start) ?? throw new InvalidOperationException("Original Docker Desktop CLI did not start");
        var stdout = CollectBoundedBindStream(process.StandardOutput.BaseStream, version == 2 ? FirstRetirementLimit : ResultLimit);
        var stderr = CollectBoundedBindStream(process.StandardError.BaseStream, ErrorLimit);
        // Keep custody until the same process returns. No forced kill, alternate
        // Docker command, retry, watch loop, or synthetic container closure.
        process.WaitForExit();
        int exitCode = process.ExitCode;
        byte[] output, errors;
        try
        {
            output = stdout.GetAwaiter().GetResult();
            errors = stderr.GetAwaiter().GetResult();
        }
        catch (IOException)
        {
            return new DockerBindResult(exitCode, containerName, "original-stream-outcome-unavailable");
        }
        try
        {
            root.AssertCurrent(os, data);
            approval.AssertCurrent(manifest);
            dockerConfig.AssertCurrent();
            dockerParents.AssertCurrent();
            AssertEmptyDockerConfig(dockerConfig.Path);
            AssertFinalPath(docker, dockerPath);
            Require(Identity(docker).SameFile(dockerIdentity), "Pinned Docker Desktop executable changed");
        }
        catch (Exception failure) when (failure is IOException || failure is InvalidDataException ||
            failure is Win32Exception || failure is UnauthorizedAccessException)
        {
            return new DockerBindResult(exitCode, containerName, "post-process-custody-unverified");
        }
        if (clock.Elapsed > TimeSpan.FromMinutes(16))
            return new DockerBindResult(exitCode, containerName, "original-client-returned-after-deadline");
        if (output == null || errors == null)
            return new DockerBindResult(exitCode, containerName, "original-stream-byte-limit-exceeded");
        if (exitCode != 0)
            return new DockerBindResult(exitCode, containerName, BindDiagnostic(exitCode, errors));
        try
        {
            return new DockerBindResult(exitCode, containerName, "verified-inventory", VerifyBindResult(output, manifestSha256, selected));
        }
        catch (Exception failure) when (failure is JsonException || failure is DecoderFallbackException ||
            failure is InvalidOperationException || failure is InvalidDataException || failure is KeyNotFoundException ||
            failure is ArgumentOutOfRangeException || failure is FormatException)
        {
            return new DockerBindResult(exitCode, containerName, "original-inventory-response-unverified");
        }
    }

    static string BindMount(string source, string name) =>
        "type=bind,source=" + source + ",target=" + InspectionRoot + "/" + name +
        ",readonly";

    static void AssertEmptyDockerConfig(string path)
    {
        using var entries = Directory.EnumerateFileSystemEntries(path).GetEnumerator();
        Require(!entries.MoveNext(), "The independently protected Docker CLI config directory must be empty");
    }

    static string Digest(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

    static string BindDiagnostic(int exitCode, byte[] errors)
    {
        var text = Encoding.UTF8.GetString(errors);
        if (exitCode == 78)
        {
            var lines = text.Split('\n');
            if (Array.Exists(lines, line => line.TrimEnd('\r') ==
                "Offline installation inventory refused. Unexpected Windows Desktop projection metadata"))
                return "reader-refused-windows-file-projection";
            if (Array.Exists(lines, line => line.TrimEnd('\r') == "Offline installation inventory unavailable."))
                return "reader-runtime-unavailable";
            // Only report fixed reader messages. Arbitrary Docker or guest text stays private.
            const string prefix = "Offline installation inventory refused. ";
            foreach (var line in lines)
            {
                switch (line.TrimEnd('\r'))
                {
                    case prefix + "An ext4 filesystem requires replay or repair": return "ext4-replay-or-repair-required";
                    case prefix + "Approved copy hash or identity differs": return "copy-identity-mismatch";
                    case prefix + "Approved ext4 superblock differs": return "ext4-superblock-mismatch";
                    case prefix + "Selected ext4 identity or geometry differs": return "ext4-identity-mismatch";
                    case prefix + "Pinned installation record differs": return "installation-record-mismatch";
                    case prefix + "Unexpected guest directory type, owner, or permissions": return "guest-directory-metadata";
                    case prefix + "Unexpected installation record metadata": return "installation-record-metadata";
                    case prefix + "Unexpected bootstrap record permissions": return "bootstrap-record-permissions";
                    case prefix + "Canonical installed bootstrap receipt linkage differs": return "bootstrap-receipt-mismatch";
                    case prefix + "Canonical bootstrap state or independent release pin differs": return "bootstrap-state-mismatch";
                }
            }
            if (Array.Exists(lines, line => line.StartsWith("Offline installation inventory refused. ", StringComparison.Ordinal)))
                return "reader-refused-protected-inputs";
        }
        if (exitCode == 124) return "original-inspector-deadline";
        if (text.Contains("No space left on device", StringComparison.OrdinalIgnoreCase)) return "runtime-scratch-capacity";
        if (text.Contains("Cannot allocate memory", StringComparison.OrdinalIgnoreCase)) return "runtime-memory-capacity";
        if (text.Contains("bind source path does not exist", StringComparison.OrdinalIgnoreCase)) return "desktop-file-bind-unavailable";
        if (text.Contains("is already in use by container", StringComparison.OrdinalIgnoreCase)) return "original-container-name-already-held";
        if (text.Contains("failed to connect", StringComparison.OrdinalIgnoreCase) ||
            text.Contains("error during connect", StringComparison.OrdinalIgnoreCase)) return "desktop-local-pipe-unavailable";
        return "original-container-outcome-unsettled";
    }

    static async Task<byte[]> CollectBoundedBindStream(Stream input, int limit)
    {
        using var output = new MemoryStream();
        var buffer = new byte[1024];
        bool overflow = false;
        while (true)
        {
            int count = await input.ReadAsync(buffer.AsMemory()).ConfigureAwait(false);
            if (count == 0) break;
            if (output.Length + count > limit) overflow = true;
            if (!overflow) output.Write(buffer, 0, count);
        }
        return overflow ? null : output.ToArray();
    }

    static string VerifyBindResult(byte[] output, string manifestSha256, JsonElement selected)
    {
        var json = new UTF8Encoding(false, true).GetString(output);
        Require(json.EndsWith("\n", StringComparison.Ordinal) &&
            json.IndexOfAny(new[] { '\r', '\n' }, 0, json.Length - (json.EndsWith("\r\n", StringComparison.Ordinal) ? 2 : 1)) < 0,
            "Expected one original inspection stdout record");
        using var result = JsonDocument.Parse(json);
        var root = result.RootElement;
        int version = selected.GetProperty("version").GetInt32();
        bool firstRetirement = version == 2;
        Require((version == 1 || firstRetirement) && root.EnumerateObject().Count() == (firstRetirement ? 14 : 13) &&
            root.GetProperty("version").GetInt32() == version &&
            root.GetProperty("purpose").GetString() == "gaia-local-native-offline-installation-inventory-result-v" + version &&
            root.GetProperty("transport").GetString() == "windows-file-bind" &&
            root.GetProperty("approvalSha256").GetString() == manifestSha256 &&
            root.GetProperty("installationId").GetString() == selected.GetProperty("installation").GetProperty("installationId").GetString() &&
            root.GetProperty("selectedReleaseId").GetString() == selected.GetProperty("installation").GetProperty("selectedReleaseId").GetString() &&
            JsonElement.DeepEquals(root.GetProperty("history"), selected.GetProperty("history")) &&
            JsonElement.DeepEquals(root.GetProperty("copies"), selected.GetProperty("copies")) &&
            root.GetProperty("records").ValueKind == JsonValueKind.Object &&
            root.GetProperty("records").EnumerateObject().Count() == (firstRetirement ? 4 : 3) &&
            root.GetProperty("records").GetProperty("hashes").ValueKind == JsonValueKind.Object &&
            root.GetProperty("records").GetProperty("guardsPresent").ValueKind == JsonValueKind.Object &&
            root.GetProperty("records").GetProperty("bootstrap").ValueKind == JsonValueKind.Object &&
            !root.GetProperty("currentPhysicalStateVerified").GetBoolean() &&
            !root.GetProperty("preShutdownCutVerified").GetBoolean() &&
            !root.GetProperty("recoveryAuthorized").GetBoolean() &&
            !root.GetProperty("admissionGranted").GetBoolean(), "Exact original non-admitting inspection stdout required");
        if (firstRetirement)
        {
            var inventory = root.GetProperty("records").GetProperty("firstRetirement");
            // The pinned Python reader writes compact, sorted, ASCII-only public census fields.
            var digest = Digest(Encoding.UTF8.GetBytes(inventory.GetRawText() + "\n"));
            Require(inventory.GetProperty("version").GetInt32() == 1 &&
                inventory.GetProperty("purpose").GetString() == "gaia-first-retired-native-inventory-v1" &&
                inventory.GetProperty("installationId").GetString() == root.GetProperty("installationId").GetString() &&
                inventory.GetProperty("filesystemUuid").GetString() == selected.GetProperty("copies").GetProperty("data").GetProperty("filesystemUuid").GetString() &&
                inventory.GetProperty("scopeSha256").GetString() == selected.GetProperty("history").GetProperty("scopeSha256").GetString() &&
                root.GetProperty("inventorySha256").GetString() == digest,
                "First-retirement offline census or commitment differs");
        }
        return json.TrimEnd('\r', '\n');
    }
}
