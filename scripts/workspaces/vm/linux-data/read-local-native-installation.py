#!/usr/bin/python3
"""Verify fixed installation records on two independently approved offline VHDX copies."""

import argparse
import hashlib
import json
import os
import re
import socket
import stat
import sys
import tempfile
import uuid
from contextlib import ExitStack

ROLE_NAMES = ("os", "data")
WINDOWS_DIRECTORY = "/inspection-input"
WINDOWS_MANIFEST = WINDOWS_DIRECTORY + "/manifest.json"
PURPOSES = {
    "linux": "gaia-local-native-offline-installation-inventory-v1",
    "windows-file-bind": "gaia-local-native-offline-installation-inventory-windows-file-bind-v1",
}
GIB = 1024**3
MAX_CONTAINER_TOTAL = 1024 * GIB
MAX_APPROVAL_BYTES = 64 * 1024
MOUNT_OPTIONS = "ro,noload,nodev,nosuid,noexec"
HISTORY_BINDINGS = {
    "inspectionId", "retirementOperationId", "retirementSha256", "proofSha256", "scopeSha256",
    "claimSha256", "copyReceiptSha256", "copySettlementSha256",
}
INSTALLATION_DIGESTS = {
    "configurationSha256", "serviceSha256", "selectionSha256", "nativePolicySha256",
    "bootstrapStateSha256", "bootstrapManifestSha256",
    "selectedManifestSha256",
}
JSON_RECORD_LIMIT = 1024 * 1024
RELEASE_MANIFEST_LIMIT = 16 * 1024 * 1024


class InventoryRefused(Exception):
    """A public, bounded reason. Paths and inspected data are excluded."""


def require(condition, message):
    if not condition:
        raise InventoryRefused(message)


def exact_fields(value, fields):
    require(type(value) is dict and set(value) == fields, "Unexpected approval fields")
    return value


def unique_fields(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "Duplicate approval field")
        result[key] = value
    return result


def require_digest(value):
    require(type(value) is str and re.fullmatch(r"[0-9a-f]{64}", value), "Invalid approved SHA-256")


def require_uuid(value):
    require(type(value) is str and re.fullmatch(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", value),
            "Invalid approved UUID")
    require(uuid.UUID(value).int != 0, "Nil approved UUID")


def positive_bytes(value):
    require(type(value) is str and re.fullmatch(r"[1-9][0-9]{0,12}", value), "Invalid approved byte count")
    result = int(value)
    require(result <= MAX_CONTAINER_TOTAL, "Approved byte count exceeds inspection limit")
    return result


def path_components(path):
    require(type(path) is str and len(path) <= 1024 and path.startswith("/"), "Absolute protected path required")
    parts = path[1:].split("/")
    require(len(parts) <= 32 and all(part not in (".", "..") and re.fullmatch(r"[A-Za-z0-9._-]{1,255}", part)
                                    for part in parts), "Canonical protected path required")
    return parts


def open_directory(stack, parts):
    flags = os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC
    directory = os.open("/", flags)
    stack.callback(os.close, directory)
    for part in parts:
        directory = os.open(part, flags, dir_fd=directory)
        stack.callback(os.close, directory)
        info = os.fstat(directory)
        require(info.st_uid == 0 and info.st_mode & 0o022 == 0, "Unsafe protected directory owner or mode")
    return directory


def assert_windows_bind(fd, path):
    require(os.fstatvfs(fd).f_flag & os.ST_RDONLY, "Windows copy projection is not read-only")
    with open("/proc/self/mountinfo", "r", encoding="utf-8") as mountinfo:
        text = mountinfo.read(256 * 1024 + 1)
    require(len(text) <= 256 * 1024, "Inspection mount census exceeds the limit")
    mounts = [line.split() for line in text.splitlines()]
    matches = [fields for fields in mounts if len(fields) >= 10 and fields[4] == path]
    require(len(matches) == 1, "Exact read-only Windows file bind missing")
    mount = matches[0]
    device = os.fstat(fd).st_dev
    with open(f"/proc/self/fdinfo/{fd}", "r", encoding="ascii") as fdinfo:
        info = fdinfo.read(4096)
    ids = re.findall(r"^mnt_id:\s+([0-9]+)$", info, re.MULTILINE)
    require(ids == [mount[0]] and mount[2] == f"{os.major(device)}:{os.minor(device)}"
            and "ro" in mount[5].split(","), "Held file is not on the exact read-only bind")
    return ids[0]


def open_file(stack, directory, name, transport="linux"):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
    fd = os.open(name, flags, dir_fd=directory)
    stack.callback(os.close, fd)
    info = os.fstat(fd)
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, "A single-link regular file is required")
    if transport == "windows-file-bind":
        # Desktop synthesizes POSIX ownership and permission bits. The Windows
        # carrier holds NTFS custody and Linux verifies the exact read-only bind.
        assert_windows_bind(fd, WINDOWS_DIRECTORY + "/" + name)
    else:
        require(info.st_uid == 0 and info.st_mode & 0o077 == 0, "A private root-owned file is required")
    return fd, info


def identity(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid,
            info.st_nlink, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def read_approval(stack, path, approved_sha256, transport):
    if transport == "windows-file-bind":
        require(path == WINDOWS_MANIFEST, "Exact Windows manifest mount path required")
    parts = path_components(path)
    directory = open_directory(stack, parts[:-1])
    if transport == "windows-file-bind":
        require(stat.S_IMODE(os.fstat(directory).st_mode) == 0o700 and
                os.fstatvfs(directory).f_flag & os.ST_RDONLY, "Private read-only Windows mount directory required")
    fd, before = open_file(stack, directory, parts[-1], transport)
    require(0 < before.st_size <= JSON_RECORD_LIMIT, "Approval byte limit exceeded")
    raw = os.pread(fd, before.st_size + 1, 0)
    require(len(raw) == before.st_size and identity(os.fstat(fd)) == identity(before), "Protected approval changed")
    require(hashlib.sha256(raw).hexdigest() == approved_sha256, "Independent approval pin differs")
    value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)
    require(type(value) is dict and type(value.get("version")) is int and value["version"] in (1, 2),
            "Unsupported inspection version")
    version = value["version"]
    fields = {"version", "purpose", "copyDirectory", "history", "installation", "copies"}
    exact_fields(value, fields | ({"frozenScope"} if version == 2 else set()))
    require(version != 1 or before.st_size <= MAX_APPROVAL_BYTES, "Approval byte limit exceeded")
    require(value["purpose"] == PURPOSES[transport][:-1] + str(version), "Approval and copy transport purposes differ")
    if transport == "windows-file-bind":
        require(value["copyDirectory"] == WINDOWS_DIRECTORY, "Exact protected Windows mount directory required")
    history = exact_fields(value["history"], HISTORY_BINDINGS)
    for name in ("inspectionId", "retirementOperationId"):
        require_uuid(history[name])
    for name in HISTORY_BINDINGS - {"inspectionId", "retirementOperationId"}:
        require_digest(history[name])
    installation = exact_fields(value["installation"],
                                INSTALLATION_DIGESTS | {"installationId", "selectedReleaseId", "bootstrapReleaseId"})
    for name in ("installationId", "selectedReleaseId", "bootstrapReleaseId"):
        require_uuid(installation[name])
    for name in INSTALLATION_DIGESTS:
        require_digest(installation[name])
    copies = exact_fields(value["copies"], set(ROLE_NAMES))
    for role in ROLE_NAMES:
        copy = exact_fields(copies[role], {"containerBytes", "sha256", "virtualBytes", "filesystemBytes",
                                          "partition", "filesystemUuid", "superblockSha256"})
        for name in ("containerBytes", "virtualBytes", "filesystemBytes"):
            positive_bytes(copy[name])
        require(type(copy["partition"]) is int and 0 <= copy["partition"] <= 128, "Invalid approved partition")
        require_uuid(copy["filesystemUuid"])
        require_digest(copy["sha256"])
        require_digest(copy["superblockSha256"])
    require(sum(positive_bytes(copies[role]["containerBytes"]) for role in ROLE_NAMES) <= MAX_CONTAINER_TOTAL,
            "Approved pair exceeds the inspection byte limit")
    require(copies["os"]["filesystemUuid"] != copies["data"]["filesystemUuid"], "Two distinct filesystems required")
    if version == 2:
        original_ensure_targets(value)
    return value, (fd, before), directory


def open_copy(stack, directory, role, pin, transport):
    fd, before = open_file(stack, directory, role + ".vhdx", transport)
    require(os.fstatvfs(fd).f_flag & os.ST_RDONLY, "Copy transport must be read-only")
    require(before.st_size == positive_bytes(pin["containerBytes"]), "Approved copy length differs")
    with os.fdopen(os.dup(fd), "rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    require(digest == pin["sha256"] and identity(os.fstat(fd)) == identity(before), "Approved copy hash or identity differs")
    os.lseek(fd, 0, os.SEEK_SET)
    # QEMU can reopen this exact retained object without opening an untrusted path.
    return fd, before


def filesystem_device(guest, disk, pin):
    require(guest.blockdev_getsize64(disk) == positive_bytes(pin["virtualBytes"]), "Virtual disk geometry differs")
    partitions = [part for part in guest.list_partitions() if guest.part_to_dev(part) == disk]
    if pin["partition"] == 0:
        require(not partitions, "Expected whole-disk ext4")
        selected = disk
    else:
        require(guest.part_get_parttype(disk) == "gpt", "Expected GPT Linux filesystem partition")
        choices = [part for part in partitions if guest.part_to_partnum(part) == pin["partition"]]
        require(len(choices) == 1, "Exact approved partition was not found")
        require(guest.part_get_gpt_type(disk, pin["partition"]).lower() == "0fc63daf-8483-4772-8e79-3d69d8477de4",
                "Selected GPT partition is outside the Linux filesystem profile")
        selected = choices[0]
    require(guest.blockdev_getsize64(selected) == positive_bytes(pin["filesystemBytes"]) and
            guest.vfs_type(selected) == "ext4" and guest.vfs_uuid(selected) == pin["filesystemUuid"],
            "Selected ext4 identity or geometry differs")
    parameters = guest.tune2fs_l(selected)
    features = parameters.get("Filesystem features")
    require(parameters.get("Filesystem state") == "clean" and isinstance(features, str) and
            "needs_recovery" not in features.split(),
            "An ext4 filesystem requires replay or repair")
    superblock = guest.pread_device(selected, 1024, 1024)
    require(len(superblock) == 1024 and hashlib.sha256(superblock).hexdigest() == pin["superblockSha256"],
            "Approved ext4 superblock differs")
    return selected


def guest_directory(guest, path):
    cursor = "/"
    for component in ("", *path.lstrip("/").split("/")):
        if component:
            cursor = cursor.rstrip("/") + "/" + component
        info = guest.lstatns(cursor)
        require(stat.S_ISDIR(info["st_mode"]) and info["st_uid"] == 0 and info["st_mode"] & 0o022 == 0,
                "Unexpected guest directory type, owner, or permissions")


def guest_record(guest, path, limit):
    guest_directory(guest, path.rsplit("/", 1)[0])
    info = guest.lstatns(path)
    require(stat.S_ISREG(info["st_mode"]) and info["st_uid"] == 0 and info["st_mode"] & 0o022 == 0
            and info["st_nlink"] == 1 and 0 < info["st_size"] <= limit, "Unexpected installation record metadata")
    return info


def bootstrap_record(guest, path):
    before = guest_record(guest, path, 4096)
    require(stat.S_IMODE(before["st_mode"]) == 0o600, "Unexpected bootstrap record permissions")
    raw = guest.pread(path, before["st_size"], 0)
    require(len(raw) == before["st_size"] and guest_record(guest, path, 4096) == before, "Bootstrap record changed")
    return raw, json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)


def compact_line(value):
    return (json.dumps(value, ensure_ascii=True, separators=(",", ":")) + "\n").encode("ascii")


def inspect_bootstrap(guest, releases, installation):
    raw, state = bootstrap_record(guest, releases + "bootstrap-current.json")
    require(hashlib.sha256(raw).hexdigest() == installation["bootstrapStateSha256"],
            "Independently pinned bootstrap state differs")
    exact_fields(state, {"version", "operationId", "sourceReleaseId", "manifestSha256"})
    require_uuid(state["operationId"])
    ordered_state = {"version": 1, "operationId": state["operationId"], "sourceReleaseId": installation["bootstrapReleaseId"],
                     "manifestSha256": installation["bootstrapManifestSha256"]}
    require(raw == compact_line(ordered_state), "Canonical bootstrap state or independent release pin differs")

    path = releases + "bootstrap-history/" + state["operationId"] + ".installed.json"
    receipt_raw, receipt = bootstrap_record(guest, path)
    # The maintained publisher writes this closed installed receipt. The operation
    # ID is derived solely from the independently pinned state, not from the receipt.
    ordered_receipt = {"version": 1, "status": "installed", "role": "trusted-bootstrap",
                       "operationId": state["operationId"], "sourceReleaseId": state["sourceReleaseId"],
                       "manifestSha256": state["manifestSha256"]}
    require(type(receipt) is dict, "Invalid bootstrap receipt")
    if "previousBootstrapSha256" in receipt:
        require_digest(receipt["previousBootstrapSha256"])
        ordered_receipt["previousBootstrapSha256"] = receipt["previousBootstrapSha256"]
    require(receipt_raw == compact_line(ordered_receipt), "Canonical installed bootstrap receipt linkage differs")
    return {"operationId": state["operationId"], "sourceReleaseId": state["sourceReleaseId"],
            "stateSha256": installation["bootstrapStateSha256"],
            "observedInstalledReceiptSha256": hashlib.sha256(receipt_raw).hexdigest()}


def inspect_installation(guest, installation):
    root = "/var/lib/gaia-machine-installations/" + installation["installationId"]
    inputs = root + "/input/"
    releases = root + "/release-root/"
    files = {
        "configurationSha256": (inputs + "config.json", JSON_RECORD_LIMIT),
        "serviceSha256": (inputs + "service.json", JSON_RECORD_LIMIT),
        "selectionSha256": (inputs + "release.json", JSON_RECORD_LIMIT),
        "nativePolicySha256": (inputs + "native-capacity.json", JSON_RECORD_LIMIT),
        "bootstrapManifestSha256": (releases + "launcher/release-manifest.json", RELEASE_MANIFEST_LIMIT),
        "selectedManifestSha256": (
            releases + "releases/" + installation["selectedReleaseId"] + "/release-manifest.json", RELEASE_MANIFEST_LIMIT),
    }
    hashes = {}
    for name, (path, limit) in files.items():
        before = guest_record(guest, path, limit)
        digest = guest.checksum("sha256", path)
        require(guest_record(guest, path, limit) == before and digest == installation[name], "Pinned installation record differs")
        hashes[name] = digest
    guards = {"maintenancePending": inputs + "maintenance-pending.json",
              "bootstrapPending": releases + "bootstrap-pending.json"}
    present = {}
    for name, path in guards.items():
        guest_directory(guest, path.rsplit("/", 1)[0])
        # libguestfs exists uses lstat; a dangling link is present and refused by guest_record.
        present[name] = bool(guest.exists(path))
        if present[name]:
            guest_record(guest, path, JSON_RECORD_LIMIT)
    return {"hashes": hashes, "guardsPresent": present, "bootstrap": inspect_bootstrap(guest, releases, installation)}



def metadata_digest(value, newline=True):
    encoded = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256((encoded + ("\n" if newline else "")).encode("utf-8")).hexdigest()


def checked_json(guest, path, limit=65536, private=False):
    before = guest_record(guest, path, limit)
    if private:
        require(stat.S_IMODE(before["st_mode"]) == 0o600, "Protected journal permissions differ")
    raw = guest.pread(path, before["st_size"], 0)
    require(len(raw) == before["st_size"] and guest_record(guest, path, limit) == before,
            "Retained metadata changed during its read")
    value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)
    require(type(value) is dict, "Expected a retained metadata object")
    return value, raw


def directory_names(guest, directory, maximum):
    guest_directory(guest, directory)
    names = guest.ls(directory)
    require(len(names) <= maximum and len(names) == len(set(names)), "Unexpected retained directory census")
    return sorted(names)


def closed_docker_inventory(guest):
    # The normal installed closed-boot reader and the post-handoff daemon verify
    # actor identity separately. No Docker command, environment or log is inspected here.
    root = "/var/lib/docker/containers"
    containers = []
    for identifier in directory_names(guest, root, 128):
        require_digest(identifier)
        config, _ = checked_json(guest, root + "/" + identifier + "/hostconfig.json", 262144)
        policy = config.get("RestartPolicy")
        require(type(policy) is dict and set(policy) == {"Name", "MaximumRetryCount"}
                and policy["Name"] == "no" and type(policy["MaximumRetryCount"]) is int
                and policy["MaximumRetryCount"] == 0 and config.get("AutoRemove") is False,
                "Unattended container restart or removal cannot be excluded")
        containers.append({"id": identifier, "restartPolicySha256": metadata_digest({
            "restartPolicy": policy, "autoRemove": False})})
    volume_root = "/var/lib/docker/volumes"
    for name in directory_names(guest, volume_root, 2):
        mode = guest.lstatns(volume_root + "/" + name)["st_mode"]
        require((name == "metadata.db" and stat.S_ISREG(mode)) or
                (name == "backingFsBlockDev" and stat.S_ISBLK(mode)), "Headless bind-only storage required")
    return containers


def original_ensure_targets(approval):
    scope = approval["frozenScope"]
    require(scope["version"] == 2 and scope["profile"] == "gaia-owner-native-host-admission-exclusion-v2"
            and scope["installationId"] == approval["installation"]["installationId"]
            and metadata_digest(scope) == approval["history"]["scopeSha256"], "Frozen retirement scope differs")
    targets = scope["targets"]
    require(type(targets) is list and 0 < len(targets) <= 64 and
            len(scope["operations"]) == len(scope["workspaces"]) == len(scope["ensureOperations"]) == len(targets)
            and scope["priorStopOperationIds"] == [], "Unsupported first-retirement operation history")
    by_operation = {row["operation"]["id"]: row for row in scope["operations"]}
    by_workspace = {row["workspaceId"]: row for row in scope["workspaces"]}
    ensures = {row["operationId"]: row for row in scope["ensureOperations"]}
    reservations = set()
    result = {}
    for target in targets:
        op, wid, rid = (target[key] for key in ("ensureOperationId", "workspaceId", "reservationId"))
        for key in (op, wid, rid):
            require_uuid(key)
        require_digest(target["specDigest"])
        require_digest(target["requestDigest"])
        generation = target["workspaceGeneration"]
        require(type(generation) is int and generation > 0 and generation <= 2**53-1,
                "Invalid workspace generation")
        require(op in by_operation and wid in by_workspace and wid not in result and rid not in reservations,
                "Ambiguous original operation or workspace")
        operation = by_operation.pop(op)["operation"]
        expected_ensure = {key: target[key] for key in ("reservationId","workspaceGeneration","requestDigest","specDigest")}
        expected_ensure["operationId"] = op
        require(metadata_digest(ensures.pop(op, None)) == metadata_digest(expected_ensure),
                "Original ensure index differs from its reservation")
        binding = {key:scope[key] for key in ("machineId","computerId","userId","assignmentGeneration")}
        binding.update(workspaceId=wid, workspaceGeneration=generation)
        retained = by_workspace[wid]
        require(operation["version"] == 3 and operation["kind"] == "workspace.ensure" and metadata_digest(operation["binding"]) == metadata_digest(binding)
                and operation["reservation"] == {"id":rid,"ensureOperationId":op}
                and operation["requestDigest"] == target["requestDigest"] and operation["specDigest"] == target["specDigest"]
                and operation["spec"]["gui"] is False and retained["generation"] == generation
                and retained["status"] == "retained" and retained["parentStatus"] in ("failed","cancelled","completed")
                and retained["lease"]["owner"] is None and retained["lease"]["expiresAt"] is None,
                "Workspace or operation differs from the retired assignment")
        reservations.add(rid)
        result[wid] = operation
    require(not by_operation and len(by_workspace) == len(result), "Unaccounted retired operation")
    return result


def workspace_directory_digest(guest, directory, generation):
    # Read directory identities only. Files within the user's workspace are private.
    rows = []
    for relative, uid in (("",0), ("files",1000), ("home",1000), ("supervisor",1000),
                          ("socket-" + str(generation),1000), ("files/artifacts",1000)):
        path = directory + ("/" + relative if relative else "")
        info = guest.lstatns(path)
        require(stat.S_ISDIR(info["st_mode"]) and info["st_uid"] == uid and info["st_mode"] & 0o077 == 0,
                "Retained workspace directory custody differs")
        rows.append({"relative":relative,"inode":str(info["st_ino"]),"mode":str(info["st_mode"]),
                     "uid":str(info["st_uid"]),"gid":str(info["st_gid"])})
    return metadata_digest(rows, newline=False)


def retained_capacity_digest(guest, root, scope):
    directory = root + "/machine-capacity-active"
    publication = scope["nativePublication"]
    current_id = publication["activationId"]
    require_uuid(current_id)
    required = {current_id + ".header.json", current_id + ".arm.json", current_id + ".active.json"}
    pinned = {current_id + ".arm.json": publication["nativeReady"]["originalDurableArmSha256"],
              current_id + ".active.json": publication["nativeActiveReceipt"]["originalDurableActiveSha256"]}
    rows = []
    names = directory_names(guest, directory, 4096)
    require(required.issubset(names), "Original native publication is incomplete")
    for name in names:
        parts = name.split(".")
        require(len(parts) == 3 and parts[2] == "json", "Unknown capacity authority entry")
        activation, suffix, _ = parts
        require_uuid(activation)
        require(suffix in ("header","arm","active","sealed") or re.fullmatch(r"page-[0-9]{3}",suffix),
                "Unknown capacity authority kind")
        record, raw = checked_json(guest, directory + "/" + name, private=True)
        kind = "page" if suffix.startswith("page-") else suffix
        require(record["activationId"] == activation and record["kind"] == kind and record["version"] == 1
                and record["profile"] == "gaia-original-native-capacity-phase-v1", "Unbound capacity authority")
        if kind == "page":
            ordinal = record["page"]["ordinal"]
            require(type(ordinal) is int and suffix == "page-" + format(ordinal,"03d"), "Incorrect page ordinal")
        digest = hashlib.sha256(raw).hexdigest()
        if name in pinned:
            require(digest == pinned[name], "Original signed capacity phase differs")
        if name == current_id + ".header.json":
            require(metadata_digest(record["header"]) == metadata_digest(publication["header"]),
                    "Original published header differs")
        rows.append({"name":name, "sha256":digest})
    return metadata_digest(rows)


def inspect_retired_data(guest, approval, containers):
    scope = approval["frozenScope"]
    expected = original_ensure_targets(approval)
    root = "/machine-agent"
    storage = "/managed-workspaces"
    require(directory_names(guest, root + "/operations", 64) == sorted(o["id"]+".json" for o in expected.values())
            and directory_names(guest, root + "/workspaces", 64) == sorted(w+".json" for w in expected)
            and directory_names(guest, storage, 64) == sorted(expected), "Retained workspace or journal census differs")
    assignment = {key:scope[key] for key in ("userId","machineId","computerId","assignmentGeneration")}
    observed, _ = checked_json(guest, root + "/identity/assignment.json", private=True)
    require(metadata_digest(observed) == metadata_digest(assignment), "Retained assignment differs")
    operations, workspaces = [], []
    for wid, frozen in sorted(expected.items()):
        op, binding = frozen["id"], frozen["binding"]
        generation = binding["workspaceGeneration"]
        journal, journal_bytes = checked_json(guest, root + "/operations/" + op + ".json", private=True)
        require(journal.get("version") == 3 and metadata_digest(journal["operation"]) == metadata_digest(frozen)
                and set(journal) <= {"version","operation","state","acceptedAt","observedAt","code"}
                and journal["state"] in ("accepted","running","outcome_unknown") and type(journal["acceptedAt"]) is str,
                "Retained operation cannot be reconciled with its original request")
        operations.append({"id":op, "requestDigest":frozen["requestDigest"],
                           "recordSha256":hashlib.sha256(journal_bytes).hexdigest(), "workspaceId":wid,
                           "workspaceGeneration":generation, "reservationId":frozen["reservation"]["id"],
                           "state":journal["state"], "specDigest":frozen["specDigest"]})
        row, row_bytes = checked_json(guest, root + "/workspaces/" + wid + ".json", private=True)
        require(set(row) == {"binding","spec","operationId","state","updatedAt"} and
                row["operationId"] == op and metadata_digest(row["binding"]) == metadata_digest(binding)
                and metadata_digest(row["spec"]) == metadata_digest(frozen["spec"])
                and row["state"] in ("provisioning","running","stopped","outcome_unknown"),
                "Retained workspace metadata differs")
        workspace = storage + "/" + wid
        owner, owner_bytes = checked_json(guest, workspace + "/owner.json", private=True)
        require(metadata_digest(owner) == metadata_digest(dict(assignment,workspaceId=wid)), "Retained workspace owner differs")
        workspaces.append({"id":wid,"generation":generation,"operationId":op,
                           "recordSha256":hashlib.sha256(row_bytes).hexdigest(), "ownerSha256":hashlib.sha256(owner_bytes).hexdigest(),
                           "directoriesSha256":workspace_directory_digest(guest, workspace, generation)})
    return {"version":1, "purpose":"gaia-first-retired-native-inventory-v1", "installationId":scope["installationId"],
            "filesystemUuid":approval["copies"]["data"]["filesystemUuid"], "scopeSha256":approval["history"]["scopeSha256"],
            "capacityHistorySha256":retained_capacity_digest(guest, root, scope),
            "operationsSha256":metadata_digest(scope["operations"]), "operations":sorted(operations,key=lambda o:o["id"]),
            "workspaces":workspaces, "containers":containers, "volumes":[]}


def inspect_copies(copy_fds, approval, scratch):
    import guestfs

    guest = guestfs.GuestFS(python_return_dict=True, environment=False)
    try:
        guest.set_backend("direct")
        guest.set_backend_settings(["force_tcg"])
        guest.set_network(False)
        guest.set_tmpdir(scratch)
        guest.set_cachedir(scratch)
        for fd, _ in copy_fds:
            guest.add_drive_opts(f"/proc/{os.getpid()}/fd/{fd}", readonly=True, format="vhdx", protocol="file")
        guest.launch()
        devices = guest.list_devices()
        require(len(devices) == len(ROLE_NAMES), "Unexpected number of appliance disks")
        by_index = {guest.device_index(device): device for device in devices}
        require(set(by_index) == {0, 1}, "Unexpected appliance disk assignment")
        fs_devices = [filesystem_device(guest, by_index[index], approval["copies"][role])
                      for index, role in enumerate(ROLE_NAMES)]
        require(not guest.mounts(), "Unexpected existing appliance mount")
        guest.mount_options(MOUNT_OPTIONS, fs_devices[0], "/")
        mask = os.ST_RDONLY | os.ST_NOSUID | os.ST_NODEV | os.ST_NOEXEC
        require(guest.statvfs("/")["flag"] & mask == mask, "Expected confined read-only ext4 mount")
        result = inspect_installation(guest, approval["installation"])
        if approval["version"] == 2:
            require(not any(result["guardsPresent"].values()), "Interrupted software update requires separate recovery")
            containers = closed_docker_inventory(guest)
            guest.umount_all()
            require(not guest.mounts(), "OS inspection did not release its mount")
            guest.mount_options(MOUNT_OPTIONS, fs_devices[1], "/")
            require(guest.statvfs("/")["flag"] & mask == mask, "Confined retained DATA mount required")
            result["firstRetirement"] = inspect_retired_data(guest, approval, containers)
        guest.umount_all()
        require(not guest.mounts(), "Read-only appliance mount did not close")
        guest.shutdown()
        return result
    finally:
        guest.close()


def run(approval_path, approval_sha256, transport):
    require(sys.platform == "linux" and os.geteuid() == 0, "A prepared Linux inspection environment is required")
    require({name for _, name in socket.if_nameindex()} == {"lo"}, "An isolated network namespace is required")
    require_digest(approval_sha256)
    os.umask(0o077)
    with ExitStack() as stack:
        approval, approval_file, approval_directory = read_approval(stack, approval_path, approval_sha256, transport)
        directory = approval_directory
        if transport == "linux":
            directory = open_directory(stack, path_components(approval["copyDirectory"]))
        require(os.fstat(directory).st_mode & 0o077 == 0 and os.fstatvfs(directory).f_flag & os.ST_RDONLY,
                "Private read-only copy directory required")
        copy_fds = [open_copy(stack, directory, role, approval["copies"][role], transport) for role in ROLE_NAMES]
        require(len({(before.st_dev, before.st_ino) for _, before in copy_fds}) == 2, "Distinct held VHDX copies required")
        with tempfile.TemporaryDirectory(prefix="gaia-offline-inventory-", dir="/tmp") as scratch:
            result = inspect_copies(copy_fds, approval, scratch)
        for fd, before in copy_fds:
            require(identity(os.fstat(fd)) == identity(before) and os.fstatvfs(fd).f_flag & os.ST_RDONLY,
                    "Protected copy identity or read-only transport changed")
        manifest_fd, manifest_before = approval_file
        require(identity(os.fstat(manifest_fd)) == identity(manifest_before), "Protected approval identity changed")
        if transport == "windows-file-bind":
            mounts = [assert_windows_bind(manifest_fd, WINDOWS_MANIFEST)]
            mounts.extend(assert_windows_bind(fd, WINDOWS_DIRECTORY + "/" + role + ".vhdx")
                          for role, (fd, _) in zip(ROLE_NAMES, copy_fds))
            require(len(set(mounts)) == 3, "Three distinct protected Windows file binds required")
    return {
        "version": approval["version"],
        "purpose": "gaia-local-native-offline-installation-inventory-result-v" + str(approval["version"]),
        **({"inventorySha256": metadata_digest(result["firstRetirement"])} if approval["version"] == 2 else {}),
        "approvalSha256": approval_sha256,
        "transport": transport,
        "history": approval["history"],
        "installationId": approval["installation"]["installationId"],
        "selectedReleaseId": approval["installation"]["selectedReleaseId"],
        "copies": approval["copies"],
        "records": result,
        "currentPhysicalStateVerified": False,
        "preShutdownCutVerified": False,
        "recoveryAuthorized": False,
        "admissionGranted": False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--transport", choices=tuple(PURPOSES), default="linux")
    parser.add_argument("approval", metavar="PROTECTED_APPROVAL_FILE")
    parser.add_argument("approval_sha256", metavar="INDEPENDENT_APPROVAL_SHA256")
    args = parser.parse_args()
    try:
        result = run(args.approval, args.approval_sha256, args.transport)
    except InventoryRefused as error:
        print(f"Offline installation inventory refused. {error}", file=sys.stderr)
        return 78
    except (OSError, ValueError, RuntimeError, ImportError, KeyError, AttributeError, TypeError, OverflowError):
        print("Offline installation inventory unavailable.", file=sys.stderr)
        return 78
    print(json.dumps(result, sort_keys=True, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    sys.exit(main())
