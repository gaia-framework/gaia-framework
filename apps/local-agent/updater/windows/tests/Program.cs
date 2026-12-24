using System.Security.Cryptography;
using System.Text.Json;
using Gaia.Agent.Tray;

if (args is ["--reject-sequence", var changed])
{
    try { WindowsPackage.CheckIdentity(changed, "0.2.0"); }
    catch (InvalidDataException)
    {
        Console.WriteLine("PASS installer lacking a transactional rollback boundary rejected.");
        return 0;
    }
    throw new InvalidOperationException("Unsafe upgrade accepted.");
}
if (args.Length is < 1 or > 2) return 2;
var input = args[0];
var version = args.Length == 2 ? args[1] : "0.2.0";
using var local = new LocalStatus { ExpectedDevice = null };
if (local.Current != State.Stopped) return 3;
using var package = File.OpenRead(input);
var now = DateTimeOffset.UtcNow;
var manifest = new Release(1, "gaia-local-agent", version, "0.1.0", "preview", "windows", "x64",
    Convert.ToHexStringLower(SHA256.HashData(package)), package.Length, 1, 1, now.AddHours(12).UtcDateTime.ToString("O"));
var settings = new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
using var signing = ECDsa.Create(ECCurve.NamedCurves.nistP256);
using var impostor = ECDsa.Create(ECCurve.NamedCurves.nistP256);
var trusted = signing.ExportSubjectPublicKeyInfo();
const string installed = "0.1.0";

Release Check(Release candidate, ECDsa? signer = null, bool change = false, bool duplicate = false)
{
    var bytes = JsonSerializer.SerializeToUtf8Bytes(candidate, settings);
    if (duplicate) bytes = [..bytes[..^1], ..",\"schema\":1}"u8];
    var proof = (signer ?? signing).SignData(bytes, HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence);
    if (change) bytes[5] ^= 1;
    package.Position = 0;
    return Release.Verify(bytes, proof, trusted, package, installed, "preview", now);
}

int rejected = 0;
void Deny(Action action)
{
    try { action(); }
    catch (Exception error) when (error is InvalidDataException or CryptographicException or JsonException)
    { rejected++; return; }
    throw new InvalidOperationException("Accepted an invalid update.");
}
if (Check(manifest) != manifest) throw new InvalidDataException();
WindowsPackage.CheckIdentity(input, manifest.Version);
Deny(() => WindowsPackage.CheckIdentity(input, installed));
Deny(() => Check(manifest, impostor));
Deny(() => Check(manifest, change:true));
Deny(() => Check(manifest, duplicate:true));
foreach (var other in new[] {
    manifest with { Channel = "stable" }, manifest with { Os = "macos" }, manifest with { Arch = "arm64" },
    manifest with { Product = "gaia-code" }, manifest with { Size = 1 }, manifest with { Schema = 2 },
    manifest with { Sha256 = new string('0',64) }, manifest with { ProtocolMin = 2 },
    manifest with { ProtocolMax = 0 }, manifest with { MinimumVersion = "256.0.0" },
    manifest with { Version = installed }, manifest with { Version = "0.0.1" },
    manifest with { Version = "0.1.01" }, manifest with { ExpiresAt = now.AddMinutes(-1).UtcDateTime.ToString("O") }
}) Deny(() => Check(other));
var open = new UpdatePolicy(null, false, 0, 24);
if (UpdateCoordinator.BlockReason(manifest, open, State.Stopped, now) != null ||
    UpdateCoordinator.BlockReason(manifest, open with { Managed = true }, State.Stopped, now) == null ||
    UpdateCoordinator.BlockReason(manifest, open, State.Connected, now) == null ||
    UpdateCoordinator.BlockReason(manifest with { MinimumVersion="0.2.0" }, open, State.Stopped, now) == null ||
    UpdateCoordinator.BlockReason(manifest, open with { Start = 6, End = 6 }, State.Stopped, now) == null ||
    !(open with { Start=23, End=3 }).InWindow(2)) throw new InvalidDataException("Unsafe apply policy.");
if (WindowsPackage.Trusted(input)) throw new InvalidDataException("The test publisher must not be trusted.");
Console.WriteLine($"PASS real MSI identity, detached signature, {rejected} rejection cases, busy/window/managed policy and untrusted publisher.");
return 0;
