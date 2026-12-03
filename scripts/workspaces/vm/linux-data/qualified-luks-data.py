#!/usr/bin/python3 -I
"""Owner-operated enrollment and unlock of a separately provisioned GAIA DATA disk.

Usage: qualified-luks-data.py enroll|verify|open DEVICE_BY_ID RAW_BYTES LUKS_UUID EXT4_UUID NAME [ESCROW_FILE]

Use a trusted Ubuntu 24.04 guest with Secure Boot, its own TPM2, systemd 255+
and cryptsetup's systemd-tpm2 token plugin. The owner controls VM attachments and
excludes other storage administrators for the operation. Use fresh, independently
selected device identity, UUIDs and size. Provision a whole LUKS2 disk with one
64-byte AES-XTS key, an escrow keyslot (0), and ext4 in advance; this program never formats a disk.
Keep the recovery copy off the VM. For enrollment only, supply a 64-byte secret
in a root-owned mode 0400/0600 regular file on /run tmpfs. Remove that temporary
copy under the operator's key policy after the enrollment outcome is known.

Do not configure crypttab, automounts, or boot units for this disk. Invoke open
only after authenticated owner handoff. It leaves the validated mapper unmounted;
the owner manages mounting, unmounting and cryptsetup close. Verify proves a
TPM-only read-only unlock and closes it. An interrupted enrollment may have added
a keyslot; inspect before any follow-up. No credential authenticates a GAIA
tenant here: the unlock authority is this VM's TPM under its current PCR7.
"""

import argparse
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import uuid


def require(condition, message):
    if not condition:
        raise ValueError(message)


def command(*args, pass_fds=()):
    # Prevent prompting, key-agent inheritance and host-controlled plugin search paths.
    result = subprocess.run(
        args, check=True, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
        env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}, pass_fds=pass_fds,
    )
    return result.stdout.decode().strip()


def fields(output):
    return dict(line.split("=", 1) for line in output.splitlines() if "=" in line)


def sys_block(device):
    dev = device.stat()
    require(stat.S_ISBLK(dev.st_mode), "Expected a block device")
    return Path(f"/sys/dev/block/{os.major(dev.st_rdev)}:{os.minor(dev.st_rdev)}").resolve(strict=True)


def check_idle(block, device, *, held_exclusive_fd=None):
    require(not any((block / "holders").iterdir()), "Device has active holders")
    require(not any(block.glob("*/partition")), "Device has child partitions")
    devno = (block / "dev").read_text().strip()
    require(all(line.split()[2] != devno for line in Path("/proc/self/mountinfo").read_text().splitlines()),
            "Device is mounted")
    # Linux claims active swap block devices exclusively. Probe the selected
    # disk itself instead of following unrelated filenames from /proc/swaps.
    fd = held_exclusive_fd
    if fd is None:
        fd = os.open(device, os.O_RDONLY | os.O_NONBLOCK | os.O_EXCL | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        require(stat.S_ISBLK(info.st_mode) and
                f"{os.major(info.st_rdev)}:{os.minor(info.st_rdev)}" == devno,
                "Exclusive device identity changed")
    finally:
        if held_exclusive_fd is None:
            os.close(fd)


def hyperv_t10_identifier(page):
    # SPC Device Identification VPD: binary LU-associated T10 designator, MSFT vendor ID, full VHD identifier.
    require(len(page) >= 4 and page[:2] == b"\x00\x83" and int.from_bytes(page[2:4], "big") == len(page) - 4,
            "Invalid SCSI device identification page")
    pos, selected = 4, None
    while pos < len(page):
        require(pos + 4 <= len(page), "Truncated SCSI designator")
        header = page[pos:pos + 4]
        end = pos + 4 + header[3]
        require(header[3] and end <= len(page), "Invalid SCSI designator length")
        identifier = page[pos + 4:end]
        if header[:2] == b"\x01\x01" and identifier.startswith(b"MSFT    "):
            require(header == b"\x01\x01\x00\x18" and selected is None, "Ambiguous or invalid Hyper-V LU identity")
            selected = identifier
        pos = end
    return selected


def check_scsi_alias(alias, device, block, props):
    links = props.get("DEVLINKS", "").split()
    serial = props.get("ID_SERIAL", "")
    require(props.get("DEVTYPE") == "disk" and str(alias) in links and re.fullmatch(r"[A-Za-z0-9_.:+-]+", serial),
            "SCSI disk identity mismatch")
    if alias.name == "scsi-" + serial:
        return
    require(re.fullmatch(r"scsi-14d53465420202020[0-9a-f]{32}", alias.name), "Unsupported secondary SCSI identifier")
    primary = alias.with_name("scsi-" + serial)
    devno = device.stat().st_rdev
    require(str(primary) in links and primary.is_symlink() and primary.stat().st_rdev == alias.stat().st_rdev == devno
            and (block / "dev").read_text().strip() == f"{os.major(devno)}:{os.minor(devno)}",
            "Secondary SCSI link names a different device")
    with (block / "device/vpd_pg83").open("rb") as page:
        identifier = hyperv_t10_identifier(page.read(4 + 65535 + 1))
    require(identifier is not None and alias.name == "scsi-1" + identifier.hex(), "Hyper-V T10 identity mismatch")


def check_disk(args):
    alias = Path(args.device)
    require(re.fullmatch(r"/dev/disk/by-id/scsi-[A-Za-z0-9_.:+-]+", args.device)
            and alias.is_symlink(), "Expected a whole SCSI disk by its persistent by-id link")
    device = alias.resolve(strict=True)
    block = sys_block(device)
    require((block / "device/subsystem").resolve(strict=True).name == "scsi"
            and not (block / "partition").exists(), "Expected a whole SCSI disk")
    props = fields(command("udevadm", "info", "--query=property", "--name", device))
    check_scsi_alias(alias, device, block, props)
    require(int(command("blockdev", "--getsize64", device)) == args.raw_bytes, "Unexpected DATA size")
    check_idle(block, device)
    signature = fields(command("blkid", "-p", "-o", "export", device))
    require(signature.get("TYPE") == "crypto_LUKS" and signature.get("VERSION") == "2"
            and signature.get("UUID") == args.luks_uuid and "PTTYPE" not in signature,
            "Expected the selected whole-disk LUKS2 header")
    return device


def secure_boot():
    efivars = Path("/sys/firmware/efi/efivars")
    for name, value in (("SecureBoot", 1), ("SetupMode", 0)):
        data = (efivars / f"{name}-8be4df61-93ca-11d2-aa0d-00e098032b8c").read_bytes()
        require(len(data) == 5 and data[4] == value, "UEFI Secure Boot must be enforcing")
    require(Path("/dev/tpmrm0").is_char_device()
            and Path("/sys/class/tpm/tpm0/tpm_version_major").read_text().strip() == "2",
            "TPM2 resource manager required")


def metadata(device):
    return json.loads(command("cryptsetup", "luksDump", "--dump-json-metadata", device))


def selected_token(header):
    tokens = header["tokens"]
    require(len(tokens) == 1, "Expected exactly one TPM2 token")
    token_id, token = next(iter(tokens.items()))
    slots = token.get("keyslots", [])
    require(token["type"] == "systemd-tpm2" and token.get("tpm2-pcrs") == [7]
            and token.get("tpm2-pcr-bank") == "sha256" and not token.get("tpm2-pin")
            and len(slots) == 1 and slots[0] != "0"
            and set(header["keyslots"]) == {"0", slots[0]}, "Unexpected enrolled slot or PCR policy")
    return token_id


def open_escrow(path):
    key = Path(path)
    require(key.is_absolute() and Path("/run") in key.parents and key == key.resolve(strict=True),
            "Escrow must be a canonical file under /run")
    for parent in key.parents:
        info = parent.stat()
        require(info.st_uid == 0 and not info.st_mode & 0o022, "Unsafe escrow ancestor")
    # O_NONBLOCK also prevents a substituted FIFO from blocking validation.
    fd = os.open(key, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                and stat.S_IMODE(info.st_mode) in (0o400, 0o600) and info.st_size == 64,
                "Require a protected 64-byte operator escrow file")
        require(command("stat", "-f", "-L", "-c", "%T", f"/proc/self/fd/{fd}", pass_fds=(fd,)) == "tmpfs",
                "Escrow file must reside on tmpfs")
        return fd
    except BaseException:
        os.close(fd)
        raise


def inspect_mapping(args, device, options, keep=False, pass_fds=()):
    mapper = Path("/dev/mapper") / args.name
    require(not os.path.lexists(mapper), "Mapper name already in use")
    command("cryptsetup", "open", "--type", "luks2", "--batch-mode", *options,
            *([] if keep else ["--readonly"]), device, args.name, pass_fds=pass_fds)
    keep_verified = False
    try:
        block = sys_block(mapper)
        require([child.resolve() for child in (block / "slaves").iterdir()] == [sys_block(device)]
                and (block / "dm/name").read_text().strip() == args.name, "Unexpected mapper backing")
        check_idle(block, mapper.resolve(strict=True))
        signature = fields(command("blkid", "-p", "-o", "export", mapper))
        require(signature.get("TYPE") == "ext4" and signature.get("UUID") == args.ext4_uuid
                and "PTTYPE" not in signature, "Expected the selected ext4 filesystem")
        keep_verified = keep
    finally:
        if not keep_verified:
            command("cryptsetup", "close", args.name)


def operate(args):
    import fcntl  # Linux flock for the live operator entry.

    device = check_disk(args)
    secure_boot()
    # Serialize this helper's callers; the operator separately controls the host attachment.
    devno = (sys_block(device) / "dev").read_text().strip().replace(":", "-")
    lock = os.open(f"/run/gaia-luks-data-{devno}.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        require(check_disk(args) == device, "Selected DATA device changed")
        header = metadata(device)
        require(set(header["segments"]) == {"0"} and header["segments"]["0"]["type"] == "crypt"
                and header["segments"]["0"].get("encryption") == "aes-xts-plain64"
                and all(slot.get("type") == "luks2" and slot.get("key_size") == 64
                        for slot in header["keyslots"].values())
                and not header["segments"]["0"].get("flags") and not header["config"].get("requirements"),
                "Expected one AES-XTS-512 LUKS2 segment and standard keyslots")
        if args.mode == "enroll":
            require(set(header["keyslots"]) == {"0"} and not header["tokens"],
                    "Enroll only a separately provisioned single escrow slot")
            fd = open_escrow(args.escrow)
            try:
                key_file = f"/proc/self/fd/{fd}"
                inspect_mapping(args, device, ["--key-slot", "0", "--key-file", key_file], pass_fds=(fd,))
                require(check_disk(args) == device and metadata(device) == header,
                        "Device or metadata changed before enrollment")
                command("systemd-cryptenroll", "--tpm2-device=/dev/tpmrm0", "--tpm2-pcrs=7:sha256",
                        "--tpm2-public-key-pcrs=", "--tpm2-pcrlock=", "--tpm2-with-pin=no",
                        f"--unlock-key-file={key_file}", device, pass_fds=(fd,))
            finally:
                os.close(fd)
        token = selected_token(metadata(device))
        inspect_mapping(args, device, ["--token-only", "--token-id", token], keep=args.mode == "open")
    finally:
        os.close(lock)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("mode", choices=["enroll", "verify", "open"])
    parser.add_argument("device")
    parser.add_argument("raw_bytes", type=int)
    parser.add_argument("luks_uuid")
    parser.add_argument("ext4_uuid")
    parser.add_argument("name")
    parser.add_argument("escrow", nargs="?")
    args = parser.parse_args()
    require(os.geteuid() == 0, "Owner-operated root invocation required")
    require((args.escrow is not None) == (args.mode == "enroll"), "Escrow is required only for enroll")
    require(0 < args.raw_bytes < 2**63 and args.raw_bytes % 512 == 0, "Expected exact disk size in bytes")
    for value in (args.luks_uuid, args.ext4_uuid):
        require(str(uuid.UUID(value)) == value and uuid.UUID(value).int != 0, "Expected canonical UUID")
    require(args.luks_uuid != args.ext4_uuid and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", args.name),
            "Require distinct UUIDs and a simple mapper name")
    operate(args)
    print(f"{args.mode} succeeded for {args.luks_uuid} ({args.ext4_uuid})")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
