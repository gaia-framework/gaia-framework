using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Gaia.Agent.Tray;

internal sealed record Release(int Schema, string Product, string Version, string MinimumVersion,
    string Channel, string Os, string Arch, string Sha256, long Size, int ProtocolMin, int ProtocolMax, string ExpiresAt)
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        RespectRequiredConstructorParameters = true,
        RespectNullableAnnotations = true,
        AllowDuplicateProperties = false
    };

    internal static string InstalledVersion => typeof(Release).Assembly.GetName().Version!.ToString(3);
    internal static byte[]? TrustedKey()
    {
        using var resource = typeof(Release).Assembly.GetManifestResourceStream("Gaia.Agent.UpdateKey");
        if (resource == null) return null;
        using var bytes = new MemoryStream();
        resource.CopyTo(bytes);
        return bytes.ToArray();
    }

    internal static Release Verify(byte[] manifest, byte[] signature, byte[] spki, Stream package,
        string installedVersion, string channel, DateTimeOffset now)
    {
        using var verifier = ECDsa.Create();
        verifier.ImportSubjectPublicKeyInfo(spki, out int length);
        if (length != spki.Length || verifier.ExportParameters(false).Curve.Oid.Value != "1.2.840.10045.3.1.7"
            || !verifier.VerifyData(manifest, signature, HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence))
            throw new CryptographicException("Untrusted release.");

        var result = JsonSerializer.Deserialize<Release>(manifest, Json) ?? throw new InvalidDataException();
        if (result.Schema != 1 || result.Product != "gaia-local-agent" || result.Channel != channel
            || channel is not ("stable" or "preview") || result.Os != "windows" || result.Arch != "x64"
            || result.ProtocolMin != 1 || result.ProtocolMax < 1 || result.Size is <= 0 or > 536870912
            || result.Size != package.Length || !result.ExpiresAt.EndsWith('Z')
            || !DateTimeOffset.TryParseExact(result.ExpiresAt, ["yyyy-MM-dd'T'HH:mm:ss'Z'", "yyyy-MM-dd'T'HH:mm:ss.FFFFFFF'Z'"],
                System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.AssumeUniversal, out var expires)
            || expires <= now)
            throw new InvalidDataException("Incompatible or expired release.");

        var candidate = Parse(result.Version);
        var floor = Parse(result.MinimumVersion);
        var installed = Parse(installedVersion);
        if (candidate <= installed || floor > candidate)
            throw new InvalidDataException("Version policy mismatch.");

        if (!string.Equals(result.Sha256, Convert.ToHexStringLower(SHA256.HashData(package)), StringComparison.Ordinal))
            throw new CryptographicException("Package changed.");
        return result;
    }

    internal static Version Parse(string text)
    {
        if (!System.Version.TryParse(text, out var version) || version.Build < 0 || version.Revision >= 0
            || version.Major > 255 || version.Minor > 255 || version.Build > 65535 || version.ToString() != text)
            throw new InvalidDataException("Invalid MSI version.");
        return version;
    }
}
