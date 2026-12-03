# Operator-managed encrypted DATA on Ubuntu

Use this procedure for a **new, separately provisioned DATA disk** on a trusted Ubuntu 24.04 Hyper-V guest. The owner unlocks the disk after an authenticated handoff. Each VM needs its own vTPM. Secure Boot must be enabled and UEFI Setup Mode disabled. The TPM enrollment uses PCR 7 from the SHA-256 bank. The escrow key remains an independent recovery authority.

## Provision once

1. Select a **new allocation** by VM ID, SCSI slot, whole-disk `/dev/disk/by-id/scsi-…` identity and exact byte size. Record distinct LUKS and ext4 UUIDs outside the guest. Keep the VM attachment stable and exclude competing host storage operations, guest storage administrators and automounters throughout. An empty signature probe or an unfamiliar UUID is insufficient evidence of a new disk.
2. Use stock `cryptsetup` to provision LUKS2 with `aes-xts-plain64`, a 512-bit volume key, the selected LUKS UUID and one operator escrow key in slot 0. Create ext4 with the selected filesystem UUID inside that mapping and close it. Existing disks, checkpoints and backing parents are outside this provisioning step.
3. Keep the protected recovery copy of the 64-byte random escrow key off the VM. For enrollment, make it available in a root-owned regular file on `/run` tmpfs, mode `0400` or `0600`, under root-owned directories without group or other write permission. Supply its filename only. After successful verification, remove the temporary copy under the operator's key policy. Preserve the off-VM recovery copy separately from the virtual disks and TPM state.
4. On Ubuntu Noble the required software includes Python 3, udev, util-linux, `cryptsetup-bin`, systemd 255's `systemd-cryptenroll` and `libcryptsetup-token-systemd-tpm2.so`, and their TPM2 runtime libraries. The dated Noble 20261017 scratch image also needed `libtss2-rc0t64`. Confirm the distribution packages and `/dev/tpmrm0` before enrollment. The standard GAIA blank-DATA cloud-init seed initializes plain ext4 on its new disk; provision encrypted DATA separately from that seed.

Set the shell variables below from the selected device and owner records. `helper` is the root-protected installed copy of `qualified-luks-data.py`. `name` is an unused device-mapper name. Each command is a separate operation.

```sh
sudo /usr/bin/python3 -I "$helper" enroll "$device_by_id" "$raw_bytes" "$luks_uuid" "$ext4_uuid" "$name" "$escrow_file"
```

Enrollment first unlocks slot 0 read-only and checks the ext4 UUID. It then adds the TPM slot, performs a TPM-only read-only unlock and closes the mapping. Enrollment writes the LUKS header. After an interruption, preserve the header and inspect the actual tokens, keyslots and active mappings before taking further action. An escrow slot and a complete TPM enrollment can be checked with `verify`.

## Verify or open after handoff

```sh
sudo /usr/bin/python3 -I "$helper" verify "$device_by_id" "$raw_bytes" "$luks_uuid" "$ext4_uuid" "$name"
```

`verify` checks the disk, token policy, mapping's backing device and ext4 UUID, then closes its read-only mapper. It takes no escrow input. For a disposable cross-VM check, establish that each guest can verify its own disk. Present the selected encrypted disk to the other guest under the same Secure Boot policy and a distinct vTPM, with no escrow key available. Record the stage and underlying error. A missing runtime library, incorrect SCSI identity or missing TPM is a prerequisite failure.

After independent owner authorization and writer fencing, invoke `open`. Mount the verified mapper at the installation's configured mountpoint, verify its UUID, and start the normal agent under the applicable admission procedure.

```sh
sudo /usr/bin/python3 -I "$helper" open "$device_by_id" "$raw_bytes" "$luks_uuid" "$ext4_uuid" "$name"
sudo mount -t ext4 -o nodev,nosuid "/dev/mapper/$name" "$mountpoint"
findmnt --mountpoint "$mountpoint" --output SOURCE,FSTYPE,UUID,TARGET
```

The TPM enrollment persists in the LUKS header. The open mapper lasts until it is closed or the guest powers off. Keep boot-time crypttab, fstab and automount rules for this disk absent. The operator checks the mount before service startup. The existing agent requires its configured mountpoint and ext4 UUID. After controlling and stopping writers, unmount and close the mapper using the normal OS tools.

## Preservation and scope

Keep the original retention, owner identity, workspace and operation records. This helper supplies no in-place encryption, disk migration, host ACL change or replay of a prior operation. A migration from existing plain ext4 requires a separately authorized new encrypted allocation, verified data transfer and cutover under writer fencing. Past copies and checkpoint ancestors retain their existing confidentiality properties.

Disk and filesystem UUIDs identify the operator's selection. They can be duplicated. The helper lock coordinates its own invocations; host slot ownership and exclusion of external changes come from the surrounding procedure. PCR 7 binds the Secure Boot state; escrow holders, trusted host administrators with access to the VM and its TPM state, and privileged code in the unlocked guest remain within the trust boundary. GAIA independently authenticates its tenant and authorizes workspace access. See the [agent storage requirements](../../../../apps/workspace-machine-agent/deploy/README.md) for the required mount and retained state.

## Offline copy from an existing plain ext4 snapshot

On Windows, the protected storage owner can resolve a selected Hyper-V differencing leaf and its parent into a new standalone VHDX with `GaiaProtectedVhdxExt4.MaterializeResolvedData`. The caller supplies the selected file identities, sizes, digests and security descriptors and maintains both VM fences. The copy receives its private access policy at creation. The helper reads the complete logical disk on each side and returns the filesystem UUID, size and digest. Keep the independent snapshot protected while it is the source for the encrypted copy.

Use a separate trusted x86-64 Linux appliance, with swap disabled, for a migration to a **fresh, never-admitted** destination. Install Python 3, cryptsetup, udev and util-linux. Install `copy-qualified-luks-data.py`, `read-local-native-installation.py` and `qualified-luks-data.py` together under a protected root-owned directory. The recovery guest does not run the copier.

The host must first establish the stopped source writers and authenticate the complete current source chain, including its differencing leaf and parents. Expose the resolved logical disk to the appliance as a read-only whole SCSI disk. Independently allocate and exclusively attach the new destination, with its own SCSI ID and LUKS UUID. Provision only that destination with an empty ext4 bootstrap filesystem, a distinct bootstrap UUID and escrow slot 0. The decrypted mapper must exactly match the source's logical size, with the LUKS payload offset added to the destination's raw disk size. Preserve the original host records and all source disks. Keep other guests, hotplug changes and automounters excluded throughout.

Independently record the full plaintext SHA-256 of the source and the decrypted bootstrap destination while each is under its selected custody. The authority that provisions and verifies the empty new filesystem must bind its exact bootstrap UUID, logical size and full plaintext digest in the fresh-allocation receipt. A hash first supplied by the copy process cannot establish freshness. These hashes cover the complete logical block ranges, including filesystem metadata and unused blocks. The VHDX container bytes have a different representation. Close the bootstrap mapper. Install the independently approved selection as the **only** file `selection.json` in a fresh, root-owned mode-0700 directory `/var/lib/gaia-encrypted-data-migration/<migration-uuid>/` on separate persistent storage. Encode the selection as compact UTF-8 JSON with ordinal-sorted keys and a single trailing LF. The accepted fields are defined in `selection()` in [the copier](copy-qualified-luks-data.py). Its three custody receipt digests bind the selected source snapshot, fresh allocation and target write exclusion. The authorizing host verifies those original receipts and supplies the SHA-256 of the exact selection file independently.

```sh
sudo /usr/bin/python3 -I "$copier" "$migration_uuid" "$selection_sha256" "$escrow_file"
```

The copier probes both held whole devices with stock `blkid`, checks their ext4 superblocks for the exact clean filesystem and extent, and matches the entire destination to the independently attested empty bootstrap preimage. It holds the same destination mapper descriptor through the preimage check and write. It persists `copy-intent.json` before writing, flushes and closes the mapper, then reopens it read-only using escrow. Only after verifying the entire plaintext digest, original ext4 UUID and preserved LUKS metadata, and releasing device handles, does it publish `copy-result.json`.

### Verify an interrupted copy

If the process stops after recording its intent, fence the original writer and preserve the operation directory and both disks. On the trusted copy appliance, expose both original disks **read-only at the block-device level** with their selected SCSI identities. Keep the existing escrow file under the same controls as for the initial copy. Run the following command with the original selection digest.

```sh
sudo /usr/bin/python3 -I "$copier" --verify-interrupted "$migration_uuid" "$selection_sha256" "$escrow_file"
```

The check reads the full source and decrypted destination, validates the clean ext4 filesystem and compares both entire plaintext disks to the approved digest. Success prints a `gaia-local-native-encrypted-data-copy-observation-v1` record. Its `originalResultPresent` field tells the host whether the original writer published its result. Repeating the check verifies the bytes again. The check preserves the original intent, result and disks. A partial copy, a conflicting or partial receipt, or a changed selection fails verification and leaves the operation fenced.

An observation establishes which bytes survived. If the original result is missing, retain that uncertainty in the host's record and obtain the host's storage-verification approval for the observed state. The host signs the original result when available. Recipient TPM enrollment, placement, writer fencing and authenticated GAIA admission require their own checks.
