# Desktop Local Agent release contract (v1)

A release consists of three adjacent files. Release builders sign the native installer first, hash the final file, then sign the manifest. The Windows package is `agent.msi` and the macOS package is `agent.pkg`. All filenames are fixed by the verifier. The package must pass the platform's publisher and installation checks as well as the release signature.

* `manifest.json` is a UTF-8 JSON object with no BOM, no duplicate keys and no additional fields. Sign the exact bytes, including any final newline. Do not parse and serialize again before verification.
* `manifest.sig` is a binary ECDSA P-256 signature over the SHA-256 digest of those bytes, in ASN.1 DER format. Pin the trusted public key (SubjectPublicKeyInfo DER) in the signed application at build time. A download may never supply or replace the verification key.
* `agent.msi` or `agent.pkg` contains the signed native installer. Distribution channels must be configured by the installation or administrator. The manifest never provides an executable path, shell command or URL.

| Field | Meaning |
| --- | --- |
| schema | Integer 1 |
| product | `gaia-local-agent` |
| version | Three dotted nonnegative decimal integers, no leading zeroes, e.g. `1.2.3` |
| minimumVersion | Same format. Lowest safe installed version after this release. Must not exceed version. |
| channel | `stable` or `preview`, must match the installation |
| os | `windows` or `macos` |
| arch | `x64` or `arm64` |
| sha256 | 64 lowercase hex digits over the entire installer |
| size | Positive integer number of installer bytes |
| protocolMin, protocolMax | Inclusive integer range containing the client's protocol, currently 1 |
| expiresAt | UTC ISO time ending in Z, e.g. `2027-03-15T00:00:00Z`. Reject expired metadata. |

Accept only newer releases. Require explicit consent for changing channels and handle security floors before rollback. Defer installation while jobs are active. Revalidate the package immediately before handing it off to the OS installer. Keep signing keys out of the repository, manifests and client logs. A local unsigned build with no embedded verification key has no trusted update channel.

## Preparing a trusted desktop release

Keep the Local Agent and each desktop app independently signed and versioned. The OS verifies publisher identity and package integrity. The updater separately checks the approved channel and release metadata. Neither signature grants the agent access to a folder.

**Windows.** Complete [Azure Artifact Signing registration and identity validation](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) and create a Public Trust certificate profile. Grant the [Certificate Profile Signer role](https://learn.microsoft.com/en-us/azure/artifact-signing/concept-resources-roles) only on that profile to the protected release workflow. Use federated credentials for the release environment. Sign and timestamp the first-party payloads before packaging. Then sign and timestamp the finished MSI. Verify the chain, timestamp and expected publisher on a clean machine before generating the update metadata. Never grant a pull-request job access to the signing identity.

**macOS.** Obtain [Developer ID certificates](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/) through the Apple Developer Program. The release builder needs Developer ID Application for nested helpers and the app, Developer ID Installer for the package and a separate notarization credential. The [Mac packaging script](macos/README.md) signs from the inside out, enables hardened runtime, submits to [Apple's notary service](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution/), staples the ticket and verifies it. Verify the expected Team ID, Gatekeeper and installed launch on a clean Mac. iPhone and iPad distribution uses separate provisioning.

**Release assets.** Generate the signed update manifest from the final, verified bytes after timestamping and stapling. Upload those exact files, including the detached manifest signature. Repackaging a signed download can invalidate the recorded digest. Preserve prior releases for recovery while enforcing the minimum allowed version.
