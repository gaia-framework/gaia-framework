#Requires -Version 7.2
# Decode the subject rather than parsing localized strings with escaped commas.
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [System.Security.Cryptography.X509Certificates.X500DistinguishedName] $Subject
)

$ErrorActionPreference = 'Stop'
$reader = [System.Formats.Asn1.AsnReader]::new(
    [System.ReadOnlyMemory[byte]]::new($Subject.RawData),
    [System.Formats.Asn1.AsnEncodingRules]::DER
)
$name = $reader.ReadSequence()
$reader.ThrowIfNotEmpty()
while ($name.HasData) {
    $attributes = $name.ReadSetOf()
    while ($attributes.HasData) {
        $attribute = $attributes.ReadSequence()
        $oid = $attribute.ReadObjectIdentifier()
        if ($oid -in '2.5.4.9', '2.5.4.17') {
            throw 'Refusing publication with street address or postal code in the certificate subject.'
        }
        [void] $attribute.ReadEncodedValue()
        $attribute.ThrowIfNotEmpty()
    }
}
