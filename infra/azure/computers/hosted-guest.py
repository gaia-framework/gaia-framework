#!/usr/bin/python3
"""Prepare one dedicated Azure VM for the verified workspace machine service."""
import json
import os
import re
import ssl
import stat
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

import importlib.util

spec = importlib.util.spec_from_file_location("gaia_azure_placement", Path(__file__).with_name("verify-data.py"))
placement = importlib.util.module_from_spec(spec)
spec.loader.exec_module(placement)
CONFIG = Path("/etc/gaia/workspace-machine-agent")
ROOT = Path("/etc/gaia")
MOUNT = Path(placement.MOUNT)
LUN = Path("/dev/disk/azure/scsi1/lun0")
MARKER = MOUNT / ".gaia-hosted-computer.json"
BINDING = Path(placement.BINDING)


def need(ok, message):
    if not ok:
        raise ValueError(message)


def read(path):
    with path.open("rb") as stream:
        info = os.fstat(stream.fileno())
        need(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022, "Untrusted guest configuration")
        return json.loads(stream.read(131073))


def write(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        out.write(data)
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name, path)
    fd = os.open(path.parent, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def metadata(path):
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}), placement.RefuseRedirect())
    request = urllib.request.Request("http://169.254.169.254/metadata/" + path, headers={"Metadata": "true"})
    with client.open(request, timeout=8) as response:
        return json.loads(response.read(262144))


def exchange(image, data, operation):
    token = metadata("identity/oauth2/token?" + urllib.parse.urlencode({"api-version": "2018-02-01", "resource": image["audience"]}))
    url = urllib.parse.urlsplit(image["endpoint"])
    need(url.scheme == "https" and url.hostname and not url.username and not url.password and not url.query and not url.fragment, "Invalid guest API")
    trust = ssl.create_default_context(cafile=image.get("caFile"))
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}), placement.RefuseRedirect(), urllib.request.HTTPSHandler(context=trust))
    request = urllib.request.Request(image["endpoint"].rstrip("/") + "/" + operation, data=json.dumps(data).encode(),
                                     headers={"Content-Type": "application/json", "Authorization": "Bearer " + token["access_token"]})
    with client.open(request, timeout=15) as response:
        need(response.status == 201, "Guest authorization unavailable")
        return json.loads(response.read(16384))


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def prepare_disk(image, proof, binding, size):
    need(stat.S_ISBLK(LUN.stat().st_mode), "Dedicated SCSI data disk is missing")
    need(output("lsblk", "-dnbo", "SIZE", str(LUN)) == str(size), "Unexpected DATA disk size")
    if os.path.ismount(MOUNT):
        need(os.stat(MOUNT).st_dev == LUN.stat().st_rdev, "A different device is already mounted")
    kinds = output("wipefs", "--no-act", "--noheadings", "--output", "TYPE", str(LUN)).split()
    new = not kinds
    if new:
        need(not BINDING.exists() and not os.path.ismount(MOUNT), "Previously bound disk is empty")
        need(output("lsblk", "-nro", "TYPE", str(LUN)) == "disk" and not output("lsblk", "-nro", "MOUNTPOINTS", str(LUN)), "DATA is partitioned or mounted")
        permission = exchange(image, proof, "initialize-data")
        need(permission == {"assignmentId": proof["assignmentId"], "filesystemUuid": proof["filesystemUuid"]}, "Formatting grant differs")
        subprocess.run(["mkfs.ext4", "-q", "-U", proof["filesystemUuid"], "-L", "GAIA-DATA", str(LUN)], check=True)
    else:
        need(kinds == ["ext4"], "DATA has an unexpected signature")
    need(output("blkid", "-s", "UUID", "-o", "value", str(LUN)) == proof["filesystemUuid"], "DATA filesystem UUID differs")
    if not os.path.ismount(MOUNT):
        MOUNT.mkdir(mode=0o700, exist_ok=True)
        need(not any(MOUNT.iterdir()), "DATA mount point is occupied")
        subprocess.run(["mount", "-o", "nosuid,nodev", str(LUN), str(MOUNT)], check=True)
    if new:
        write(MARKER, json.dumps(binding).encode())
    need(read(MARKER) == binding, "Retained owner and filesystem marker differs")
    if BINDING.exists():
        need(read(BINDING) == binding, "Previously recorded VM binding differs")
    else:
        write(BINDING, json.dumps(binding).encode())
    placement.verify()


def prepare_gui_image(config):
    gui = config.get("guiDelivery")
    if not gui:
        return
    image = gui["workloadImage"]
    need(re.fullmatch(r"sha256:[0-9a-f]{64}", image) and image in config["images"]["allowed"]["workload"],
         "GUI image must be pinned and approved")
    marker = Path("/run") / ("gaia-gui-ready-" + image[7:])
    if marker.exists():
        return
    # A newly restored gallery disk can satisfy an image inspection before Firefox's files are readable at runtime speed.
    # Export a never-started, mount-free container to read the actual root filesystem before admitting tenant work.
    name = "gaia-azure-read-image-" + image[7:]
    label = "gaia.azure.prime-image"
    ids = output("docker", "container", "ls", "-aq", "--no-trunc", "--filter", "name=^/" + name + "$")
    if not ids:
        ids = output("docker", "create", "--pull=never", "--network=none", "--read-only", "--name", name,
                     "--label", label + "=" + image, "--entrypoint", "/bin/true", image)
    need(re.fullmatch(r"[0-9a-f]{64}", ids), "Unexpected image preparation container")
    facts = json.loads(output("docker", "container", "inspect", ids))[0]
    need(facts["Name"] == "/" + name and facts["Config"]["Image"] == image
         and facts["Config"]["Labels"].get(label) == image and facts["State"]["Status"] == "created"
         and facts["HostConfig"]["NetworkMode"] == "none" and facts["HostConfig"]["ReadonlyRootfs"]
         and not facts["Mounts"], "Unexpected image preparation container ownership or state")
    try:
        subprocess.run(["docker", "export", ids], stdout=subprocess.DEVNULL, timeout=240, check=True)
    finally:
        subprocess.run(["docker", "container", "rm", ids], check=True, stdout=subprocess.DEVNULL)
    write(marker, b"ready")


def prepare():
    image = read(ROOT / "hosted-image.json")
    custom = read(Path("/var/lib/cloud/instance/user-data.txt"))
    compute = metadata("instance/compute?api-version=2021-02-01")
    selection = read(CONFIG / "release.json")
    need(selection["manifestSha256"] == custom["guestReleaseSha256"] == image["guestReleaseSha256"], "Signed guest release differs")
    need(image["audience"] == custom["guestAudience"], "Azure guest audience differs")
    proof = {k: str(uuid.UUID(custom[k])) for k in ("assignmentId", "computerId", "filesystemUuid")}
    proof.update(vmId=compute["vmId"], guestReleaseSha256=image["guestReleaseSha256"])
    binding = {k: proof[k] for k in ("assignmentId", "computerId", "filesystemUuid", "vmId")}
    binding["dataDiskId"] = custom["dataDiskId"]
    placement.verify_placement(binding, compute)
    prepare_disk(image, proof, binding, int(compute["storageProfile"]["dataDisks"][0]["diskSizeGB"]) * 1024**3)
    config = read(ROOT / "hosted-agent-template.json")
    config["disk"]["filesystemUuid"] = proof["filesystemUuid"]
    need(config["disk"]["mountpoint"] == str(MOUNT), "Agent DATA mount differs")
    prepare_gui_image(config)
    write(CONFIG / "config.json", json.dumps(config).encode())
    identity = MOUNT / "machine-agent/identity/assignment.json"
    if identity.exists():
        assigned = read(identity)
        need(assigned["computerId"] == proof["computerId"], "Retained machine journal belongs to a different Computer")
        return
    grant = exchange(image, proof, "enrollment")
    credential = grant["enrollmentToken"]
    need(isinstance(credential, str) and credential.startswith("gaia_machine_enrollment_"), "Guest enrollment refused")
    write(CONFIG / "enrollment-token", credential.encode())


if __name__ == "__main__":
    try:
        prepare()
    except urllib.error.HTTPError as error:
        stage = urllib.parse.urlsplit(error.url).path.rsplit("/", 1)[-1]
        stage = stage if stage in {"compute", "token", "initialize-data", "enrollment"} else "request"
        sys.exit("Hosted guest preparation failed at " + stage + " (HTTP " + str(error.code) + ")")
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as error:
        # Credentials and response bodies never enter the journal.
        sys.exit("Hosted guest preparation failed (" + type(error).__name__ + ")")
