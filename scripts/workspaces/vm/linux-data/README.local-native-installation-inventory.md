# Offline native installation inventory

`read-local-native-installation.py` inventories a previously approved OS and data VHDX pair. It verifies their full container hashes and sizes before opening them as VHDX through libguestfs. It checks the approved ext4 identity and geometry on both disks. Version 1 mounts the OS filesystem with journal replay disabled. Version 2 also reads the retained DATA filesystem after closing the OS mount. The inventory returns the hashes of the fixed installation records, the canonical bootstrap linkage, and the presence of the two pending guard files.

The approval file and its exact byte digest come from an independently verified historical owner, release, and host-copy settlement record. Record the protected approval digest separately from the file. A successful inventory is historical copy evidence. It leaves `currentPhysicalStateVerified`, `preShutdownCutVerified`, `recoveryAuthorized`, and `admissionGranted` false. The installed bootstrap receipt is checked against the independently pinned bootstrap state and its release. Its returned digest is an observation of the inspected bytes.

## Approval file

The strict JSON object has these fields.

| Field | Required value |
| --- | --- |
| `version` | `1` |
| `purpose` | `gaia-local-native-offline-installation-inventory-v1` for Linux or `gaia-local-native-offline-installation-inventory-windows-file-bind-v1` for the Windows carrier |
| `copyDirectory` | Canonical absolute Linux directory containing the two named inputs. The Windows profile requires `/inspection-input`. |
| `history` | `inspectionId`, `retirementOperationId`, `retirementSha256`, `proofSha256`, `scopeSha256`, `claimSha256`, `copyReceiptSha256`, `copySettlementSha256` |
| `installation` | `installationId`, `selectedReleaseId`, `bootstrapReleaseId`, `configurationSha256`, `serviceSha256`, `selectionSha256`, `nativePolicySha256`, `bootstrapStateSha256`, `bootstrapManifestSha256`, `selectedManifestSha256` |
| `copies` | `os` and `data`, each with `containerBytes`, `sha256`, `virtualBytes`, `filesystemBytes`, `partition`, `filesystemUuid`, `superblockSha256`. |

Use lowercase canonical UUIDs and lowercase SHA-256 strings without a prefix. Express byte counts as positive decimal strings. `filesystemBytes` records the length of the selected extent. Use zero for whole-disk ext4 or the independently observed GPT partition number. `superblockSha256` pins the 1024-byte ext4 superblock at offset 1024 of that extent. The profile accepts parentless fixed and dynamic VHDX with 512-byte logical sectors and clean ext4. The two filesystems must have distinct UUIDs. The combined container limit is 1 TiB.

The expected files under `/var/lib/gaia-machine-installations/<installationId>` are `input/config.json`, `input/service.json`, `input/release.json`, `input/native-capacity.json`, `release-root/bootstrap-current.json`, its exact installed record at `release-root/bootstrap-history/<operationId>.installed.json`, `release-root/launcher/release-manifest.json`, and `release-root/releases/<selectedReleaseId>/release-manifest.json`. The four input records and both manifest files are checked by digest. The inventory covers these named records. Installed binaries and the files listed in the release manifests would require separate tree verification. The two guard paths are `input/maintenance-pending.json` and `release-root/bootstrap-pending.json`. Copies with a guard present can still produce an inventory showing that guard. The caller must evaluate that state before any later action.

## First retirement after reboot

Version 2 accepts the matching `-v2` purpose for the chosen transport. Include `frozenScope`, the original complete scope from backend B's committed retirement. The reader verifies its canonical digest against `history.scopeSha256`. This path covers retained headless workspaces whose original operations were native `workspace.ensure` requests. Every target, assignment, reservation, generation, specification and recorded request must match. Missing, additional and ambiguous operations require a separate disposition.

The inspector mounts the OS and DATA copies in turn using read-only ext4 with journal replay disabled. The OS supplies the fixed installation records, original container IDs and each container’s restart and automatic-removal policies. On DATA the inspector reads the protected operation and workspace records, owner metadata, capacity history and workspace directory identities. It verifies the original published header and the durable arm and active file hashes against the frozen retirement. User files, command output, machine signing keys and Docker command/environment records remain private.

The result contains the original scope and operation-set digests and the public inventory under `records.firstRetirement`. The top-level `inventorySha256` is the SHA-256 of GAIA’s sorted, compact UTF-8 JSON record including its terminal newline. `history.claimSha256` identifies the signed claim, `copyReceiptSha256` identifies the protected byte-copy receipt and `copySettlementSha256` identifies the original observer’s exit record. The checkpoint also binds the signed claim receipt and the separately verified handles-closed record. The disk digest dates to this inspection. The historical retirement continues to establish only the facts that were signed at the time.

GAIA may grant a fresh writer only after authenticated handoff, a current owner decision and the installed guest’s actor and policy checks. A preserved operation with an uncertain effect stays uncertain. Inspecting it never executes it.

## Linux invocation

Install the script and distribution Python 3.11 or newer with its libguestfs Python bindings, QEMU, and matching appliance in a trusted inspection environment. Provide private root-owned single-link `os.vhdx` and `data.vhdx` on a kernel-enforced read-only mount. Use a root-owned private directory and manifest. Every parent in their paths must be root-owned and protected from non-root writes. Control host-side mutation of the backing store for the full invocation. Supply sufficient private writable scratch at `/tmp` for libguestfs and any on-demand appliance assembly. Run with an isolated network namespace and the independently supplied approved manifest digest in `APPROVED_MANIFEST_SHA256`.

```sh
sudo /usr/bin/unshare --net -- /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C \
  /usr/bin/timeout --signal=TERM --kill-after=10s 15m \
  /usr/bin/python3 -I /opt/gaia/read-local-native-installation.py \
  /srv/gaia-inspection/manifest.json "$APPROVED_MANIFEST_SHA256"
```

## Windows carrier invocation

Use the authenticated local Windows carrier for Docker Desktop. The carrier must validate the approved NTFS paths, ancestors, identities, ACLs, and lengths, retain write- and delete-denying handles for all three source files through process exit, and verify settlement. Use the approved immutable image, no network, a read-only container root, a root-owned image directory `/inspection-input` mode `0700`, and distinct read-only single-file binds at `/inspection-input/os.vhdx`, `/inspection-input/data.vhdx`, and `/inspection-input/manifest.json`. Docker Desktop synthesizes the projected files' POSIX ownership and permission bits. The carrier establishes Windows ownership and access through NTFS. The reader checks the protected container directory, the exact kernel-enforced read-only bind for each held descriptor, stable single-link regular-file identity, and the independently approved file hashes. The carrier invokes the following fixed command inside that container.

```sh
/usr/bin/timeout --signal=TERM --kill-after=10s 15m \
  /usr/bin/python3 -I /opt/gaia/read-local-native-installation.py \
  --transport windows-file-bind /inspection-input/manifest.json "$APPROVED_MANIFEST_SHA256"
```

A successful run writes one JSON line of purpose `gaia-local-native-offline-installation-inventory-result-v1` after appliance shutdown and held-input rechecks. A refusal exits with code `78`. Require success, valid output, and independent carrier settlement before recording the evidence. The reader uses the libguestfs direct TCG appliance and has no guest boot, network, or guest execution entry point. [Python libguestfs API](https://libguestfs.org/guestfs-python.3.html) · [QEMU VHDX driver](https://github.com/qemu/qemu/blob/master/block/vhdx.c)
