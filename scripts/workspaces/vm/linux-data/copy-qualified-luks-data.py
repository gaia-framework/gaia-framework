#!/usr/bin/python3 -I
"""Offline whole-ext4 migration into a separately authorized, fresh LUKS2 recipient."""
import argparse
from contextlib import ExitStack, contextmanager
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import resource
import stat
import struct
import sys
from types import SimpleNamespace


def sibling(filename):
    path = Path(__file__).resolve().with_name(filename)
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


inventory = sibling("read-local-native-installation.py")
luks = sibling("qualified-luks-data.py")
require = inventory.require
ROOT = "/var/lib/gaia-encrypted-data-migration"
SELECTION_FILE = "selection.json"
INTENT_FILE = "copy-intent.json"
RESULT_FILE = "copy-result.json"
CHUNK = 4 * 1024 * 1024
BLKROGET, BLKGETSIZE64, BLKFLSBUF = 0x125e, 0x80081272, 0x1261  # Linux x86-64
RECEIPTS = {"sourceSnapshotReceiptSha256", "destinationAllocationReceiptSha256", "targetExclusiveReceiptSha256"}


def record_bytes(record):
    return (json.dumps(record, sort_keys=True, separators=(",", ":")) + "\n").encode()


def read_record(stack, directory, name):
    fd, info = inventory.open_file(stack, directory, name)
    require(0 < info.st_size <= inventory.MAX_APPROVAL_BYTES, "Invalid migration record length")
    blob = os.pread(fd, info.st_size, 0)
    require(len(blob) == info.st_size and inventory.identity(os.fstat(fd)) == inventory.identity(info),
            "Migration record changed")
    return blob


def selection(stack, uuid, expected, verify_interrupted):
    directory = inventory.open_directory(stack, inventory.path_components(ROOT + "/" + uuid))
    require(stat.S_IMODE(os.fstat(directory).st_mode) == 0o700, "Private migration directory required")
    fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
    records = set(os.listdir(directory))
    if verify_interrupted:
        required = {SELECTION_FILE, INTENT_FILE}
        require(records == required or records == required | {RESULT_FILE},
                "Expected the original copy intent and its optional result")
        require(read_record(stack, directory, INTENT_FILE) == record_bytes(copy_intent(uuid, expected)),
                "Original copy intent differs")
    else:
        require(records == {SELECTION_FILE}, "Migration already entered or has unexpected records")
    blob = read_record(stack, directory, SELECTION_FILE)
    require(hashlib.sha256(blob).hexdigest() == expected, "Migration selection changed")
    data = json.loads(blob, object_pairs_hook=inventory.unique_fields)
    require(blob == record_bytes(data),
            "Expected canonical compact sorted UTF-8 selection with one LF")
    inventory.exact_fields(data, RECEIPTS | {"version", "purpose", "migrationId", "logicalBytes", "sourceDevice",
        "sourceFilesystemUuid", "sourcePlaintextSha256", "destinationDevice", "destinationRawBytes",
        "destinationLuksUuid", "destinationBootstrapFilesystemUuid", "destinationBootstrapPlaintextSha256"})
    require(type(data["version"]) is int and data["version"] == 1
            and data["purpose"] == "gaia-local-native-encrypted-data-copy-selection-v1"
            and data["migrationId"] == uuid, "Unexpected migration selection")
    for field in RECEIPTS | {"sourcePlaintextSha256", "destinationBootstrapPlaintextSha256"}:
        inventory.require_digest(data[field])
    ids = [data[key] for key in ("sourceFilesystemUuid", "destinationLuksUuid", "destinationBootstrapFilesystemUuid")]
    for identifier in ids:
        inventory.require_uuid(identifier)
    require(len(set(ids)) == 3, "Fresh destination identities must be distinct")
    for field in ("sourceDevice", "destinationDevice"):
        require(re.fullmatch(r"/dev/disk/by-id/scsi-[A-Za-z0-9_.:+-]+", data[field]), "Whole SCSI by-id required")
    logical = inventory.positive_bytes(data["logicalBytes"])
    raw = inventory.positive_bytes(data["destinationRawBytes"])
    require(0 < logical < raw and logical % 512 == raw % 512 == 0, "Invalid disk geometry")
    has_result = RESULT_FILE in records
    if has_result:
        require(read_record(stack, directory, RESULT_FILE) == record_bytes(copy_result(data, expected)),
                "Original copy result differs")
    return directory, data, has_result


def copy_intent(uuid, digest):
    return {"version": 1, "purpose": "gaia-local-native-encrypted-data-copy-intent-v1",
            "migrationId": uuid, "selectionSha256": digest}


def copy_result(data, digest):
    result = {field: data[field] for field in ("migrationId", "logicalBytes", "sourceFilesystemUuid",
              "destinationLuksUuid", "destinationBootstrapFilesystemUuid")}
    return dict(result, version=1, purpose="gaia-local-native-encrypted-data-copy-v1",
                selectionSha256=digest, plaintextSha256=data["sourcePlaintextSha256"],
                sourceReadOnly=True, verifiedAfterReopen=True)


def publish(directory, name, record):
    body = record_bytes(record)
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
    with os.fdopen(fd, "wb") as stream:
        stream.write(body)
        stream.flush()
        os.fsync(stream.fileno())
    os.fsync(directory)


def block_info(fd, ioctl, fmt):
    return struct.unpack(fmt, fcntl.ioctl(fd, ioctl, bytes(struct.calcsize(fmt))))[0]


def selected_source(alias, *, held_exclusive_fd=None):
    device = Path(alias).resolve(strict=True)
    block = luks.sys_block(device)
    props = luks.fields(luks.command("udevadm", "info", "--query=property", "--name", device))
    require((block / "device/subsystem").resolve(strict=True).name == "scsi" and not (block / "partition").exists()
            and props.get("DEVTYPE") == "disk" and Path(alias).name == "scsi-" + props.get("ID_SERIAL", "")
            and alias in props.get("DEVLINKS", "").split(), "Selected source SCSI identity differs")
    luks.check_idle(block, device, held_exclusive_fd=held_exclusive_fd)
    return device


def copy_or_hash(source, size, destination=None):
    digest = hashlib.sha256()
    offset = 0
    while offset < size:
        data = os.pread(source, min(CHUNK, size - offset), offset)
        require(data, "Premature end of selected block device")
        digest.update(data)
        if destination is not None:
            view = memoryview(data)
            position = offset
            while view:
                written = os.pwrite(destination, view, position)
                require(written > 0, "Short destination write")
                position += written
                view = view[written:]
        offset += len(data)
    return digest.hexdigest()


def check_ext4(fd, identifier, size):
    # The allocation receipt binds the full empty bootstrap preimage. Reading its superblock
    # directly avoids mounting it or interpreting arbitrary directory entries.
    path = f"/proc/self/fd/{fd}"
    signature = luks.fields(luks.command("blkid", "-p", "-o", "export", path, pass_fds=(fd,)))
    require(signature.get("TYPE") == "ext4" and signature.get("UUID") == identifier
            and "PTTYPE" not in signature, "Expected the selected whole-device ext4")
    sb = os.pread(fd, 1024, 1024)
    require(len(sb) == 1024 and sb[0x68:0x78].hex() == identifier.replace("-", ""),
            "Unexpected ext4 superblock or UUID")
    magic, state = struct.unpack_from("<HH", sb, 0x38)
    incompat = struct.unpack_from("<I", sb, 0x60)[0]
    require(magic == 0xef53 and state == 1 and not incompat & 0x0c and not any(sb[0xd0:0xe0])
            and not any(sb[0xe4:0xe8]), "Ext4 must be clean with no external journal or pending replay")
    blocks = struct.unpack_from("<I", sb, 0x04)[0]
    if incompat & 0x80:  # EXT4_FEATURE_INCOMPAT_64BIT
        blocks |= struct.unpack_from("<I", sb, 0x150)[0] << 32
    log_block_size = struct.unpack_from("<I", sb, 0x18)[0]
    require(log_block_size <= 6 and blocks * (1024 << log_block_size) == size,
            "Ext4 must occupy the selected logical extent")


@contextmanager
def mapped(raw, raw_fd, key_fd, name, size, readonly):
    mapper = Path("/dev/mapper") / name
    require(not os.path.lexists(mapper) and raw.stat().st_rdev == os.fstat(raw_fd).st_rdev,
            "Mapper already exists or destination changed")
    luks.check_idle(luks.sys_block(raw), raw)
    luks.command("cryptsetup", "open", "--batch-mode", "--type", "luks2", "--key-slot", "0", "--key-file",
                 f"/proc/self/fd/{key_fd}", *(["--readonly"] if readonly else []),
                 f"/proc/self/fd/{raw_fd}", name, pass_fds=(key_fd, raw_fd))
    try:
        block = luks.sys_block(mapper)
        require([child.resolve() for child in (block / "slaves").iterdir()] == [luks.sys_block(raw)]
                and (block / "dm/name").read_text().strip() == name, "Unexpected encrypted mapper backing")
        luks.check_idle(block, mapper.resolve(strict=True))
        flags = os.O_RDONLY if readonly else os.O_RDWR
        fd = os.open(mapper.resolve(strict=True), flags | os.O_NOFOLLOW | os.O_EXCL)
        try:
            require(os.fstat(fd).st_rdev == mapper.stat().st_rdev
                    and block_info(fd, BLKGETSIZE64, "=Q") == size
                    and block_info(fd, BLKROGET, "=i") == int(readonly), "Mapper mode or usable size differs")
            yield fd
        finally:
            os.close(fd)
    finally:
        luks.command("cryptsetup", "close", name)


def copy_and_verify(data, selection_digest, directory, source_fd, parameters, verify_only):
    size = int(data["logicalBytes"])
    source_uuid = data["sourceFilesystemUuid"]
    digest = data["sourcePlaintextSha256"]
    check_ext4(source_fd, source_uuid, size)
    require(copy_or_hash(source_fd, size) == digest, "Source snapshot plaintext differs")
    if not verify_only:
        with mapped(*parameters, readonly=False) as target:
            # Keep the same exclusive target fd through inspection, durable intent and write.
            check_ext4(target, data["destinationBootstrapFilesystemUuid"], size)
            require(copy_or_hash(target, size) == data["destinationBootstrapPlaintextSha256"],
                    "Destination bootstrap preimage differs")
            publish(directory, INTENT_FILE, copy_intent(data["migrationId"], selection_digest))
            require(copy_or_hash(source_fd, size, target) == digest, "Source changed during copy")
            os.fsync(target)
            fcntl.ioctl(target, BLKFLSBUF)
    with mapped(*parameters, readonly=True) as target:
        require(copy_or_hash(target, size) == digest, "Reopened destination plaintext differs")
        check_ext4(target, source_uuid, size)


def run(args):
    require(sys.platform == "linux" and os.uname().machine == "x86_64" and os.geteuid() == 0,
            "Use a root-controlled Linux x86-64 appliance")
    require(len(Path("/proc/swaps").read_text().splitlines()) == 1, "Disable swap on the offline copy appliance")
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    inventory.require_uuid(args.migration_id)
    inventory.require_digest(args.selection_sha256)
    with ExitStack() as stack:
        directory, data, has_result = selection(stack, args.migration_id, args.selection_sha256, args.verify_interrupted)
        size = int(data["logicalBytes"])
        name = "gaia-copy-" + args.migration_id
        source = selected_source(data["sourceDevice"])
        raw = luks.check_disk(SimpleNamespace(device=data["destinationDevice"], raw_bytes=int(data["destinationRawBytes"]),
                                              luks_uuid=data["destinationLuksUuid"]))
        devices = stack.enter_context(ExitStack())
        source_fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_EXCL)
        devices.callback(os.close, source_fd)
        raw_fd = os.open(raw, os.O_RDONLY | os.O_NOFOLLOW)
        devices.callback(os.close, raw_fd)
        require(os.fstat(source_fd).st_rdev != os.fstat(raw_fd).st_rdev
                and selected_source(data["sourceDevice"], held_exclusive_fd=source_fd).stat().st_rdev == os.fstat(source_fd).st_rdev
                and block_info(source_fd, BLKROGET, "=i") == 1 and block_info(source_fd, BLKGETSIZE64, "=Q") == size,
                "Distinct devices and exact read-only source required")
        require(block_info(raw_fd, BLKROGET, "=i") == int(args.verify_interrupted),
                "Target must be read-only for recovery verification and writable for the initial copy")
        header = luks.metadata(raw)
        slots = header["keyslots"]
        segment = header["segments"].get("0", {})
        require(set(header["segments"]) == {"0"} and segment.get("type") == "crypt"
                and segment.get("encryption") == "aes-xts-plain64" and not segment.get("flags")
                and not header["config"].get("requirements") and slots.get("0", {}).get("key_size") == 64
                and int(segment["offset"]) + size == int(data["destinationRawBytes"]), "Unsupported destination LUKS layout")
        if header["tokens"]:
            luks.selected_token(header)
        else:
            require(set(slots) == {"0"}, "Unexpected destination keyslots")
        key = luks.open_escrow(args.escrow)
        devices.callback(os.close, key)
        parameters = (raw, raw_fd, key, name, size)
        copy_and_verify(data, args.selection_sha256, directory, source_fd, parameters, args.verify_interrupted)
        require(luks.metadata(raw) == header and block_info(source_fd, BLKROGET, "=i") == 1,
                "Destination header or source read protection changed")
        require(block_info(raw_fd, BLKROGET, "=i") == int(args.verify_interrupted), "Target read protection changed")
        devices.close()
        if args.verify_interrupted:
            return {"version": 1, "purpose": "gaia-local-native-encrypted-data-copy-observation-v1",
                    "migrationId": args.migration_id, "selectionSha256": args.selection_sha256,
                    "plaintextSha256": data["sourcePlaintextSha256"], "originalResultPresent": has_result}
        publish(directory, RESULT_FILE, copy_result(data, args.selection_sha256))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify-interrupted", action="store_true",
                        help="Observe an entered migration with both devices read-only; preserve its original records")
    parser.add_argument("migration_id")
    parser.add_argument("selection_sha256")
    parser.add_argument("escrow")
    try:
        observation = run(parser.parse_args())
        if observation is not None:
            print(record_bytes(observation).decode(), end="")
    except Exception as error:
        sys.exit(str(error))
