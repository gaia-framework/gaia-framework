#!/usr/bin/python3
"""Install an authenticated GAIA release into a new, unenrolled Linux image builder."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tarfile
import tempfile
import uuid

HERE = Path(__file__).resolve().parent
CONFIG = Path("/etc/gaia/workspace-machine-agent")
BASE = Path("/opt/gaia/workspace-machine-agent")
NODE = Path("/opt/gaia/node/bin/node")
UNIT = "gaia-workspace-machine-agent-verified.service"
AGENT_TEMPLATE = "agent-template.json"
NATIVE_PAYLOAD = "native-payload.tar"
PUBLISHER_KEY = "publisher.pem"
HOSTED_GUEST_UNIT = "gaia-hosted-guest.service"


def need(value, message):
    if not value:
        raise ValueError(message)


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def install(source, destination, mode):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("xb") as output, source.open("rb") as input_file:
        shutil.copyfileobj(input_file, output)
    os.chmod(destination, mode)


def verified_payload(inputs, expected, private):
    for name in ("release-distribution.json", "release-distribution.sig", NATIVE_PAYLOAD, "release-manifest.json", PUBLISHER_KEY, "node"):
        install(inputs / name, private / name, 0o400)
    der = subprocess.check_output(["openssl", "pkey", "-pubin", "-in", private / PUBLISHER_KEY, "-outform", "DER"])
    need(hashlib.sha256(der).hexdigest() == expected["publisherKeySha256"], "Publisher key differs")
    descriptor = (private / "release-distribution.json").read_bytes()
    signed = private / "signed-message"
    signed.write_bytes(b"GAIA-WORKSPACE-MACHINE-RELEASE-DESCRIPTOR\x00v1\x00" + descriptor)
    subprocess.run(["openssl", "pkeyutl", "-verify", "-rawin", "-pubin", "-inkey", private / PUBLISHER_KEY,
                    "-in", signed, "-sigfile", private / "release-distribution.sig"], check=True)
    release = json.loads(descriptor)
    need((release["architecture"], release["sourceRevision"], release["version"]) ==
         ("linux/amd64", expected["sourceRevision"], expected["version"]), "Release source or version differs")
    for field, name in (("manifest", "release-manifest.json"), ("payload", NATIVE_PAYLOAD)):
        path = private / name
        need(release[field] == {"file": name, "sha256": digest(path), "bytes": path.stat().st_size}, "Release bytes differ")
    need(digest(private / "node") == expected["nodeSha256"], "Node executable differs")
    return release["manifest"]["sha256"]


def signed_archive_member(member, destination):
    safe = tarfile.data_filter(member, destination)
    if safe.isdir():
        # data_filter drops directory modes. The signed manifest verifies those exact modes.
        need(member.mode & ~0o755 == 0, "Unsafe signed release directory mode")
        safe = safe.replace(mode=member.mode)
    return safe


def stage_release(private, release_id, manifest):
    candidate = BASE / "incoming" / release_id
    candidate.mkdir(parents=True, mode=0o700)
    (BASE / "releases").mkdir(mode=0o700)
    for directory in (BASE, BASE / "incoming", BASE / "releases", candidate):
        directory.chmod(0o700)
    with tarfile.open(private / NATIVE_PAYLOAD) as archive:
        archive.extractall(candidate, filter=signed_archive_member)
    # Installation relocates incoming files. Keep the verified installer separate.
    tools = private / "installer"
    shutil.copytree(candidate, tools, symlinks=True)
    cli = tools / "apps/workspace-machine-agent/dist/release"
    for name in ("install-release.js", "install-bootstrap.js"):
        subprocess.run([NODE, cli / name, release_id, manifest], check=True)
    selected = BASE / "launcher/apps/workspace-machine-agent/dist/release/select-release.js"
    subprocess.run([NODE, selected, release_id, manifest, "absent"], check=True)


def check_images(template):
    for kind in ("supervisor", "workload"):
        for image in template["images"]["allowed"][kind]:
            observed = subprocess.check_output(["docker", "image", "inspect", image, "--format", "{{.Id}} {{.Os}}/{{.Architecture}}"], text=True).strip()
            need(observed == image + " linux/amd64", "Pinned executor image is unavailable")


def trusted_directory(path):
    directory = path.absolute()
    for ancestor in (*reversed(directory.parents), directory):
        facts = ancestor.lstat()
        need(stat.S_ISDIR(facts.st_mode) and facts.st_uid == 0 and not facts.st_mode & 0o022,
             "Stage image inputs and policy under root-owned, non-writable directories without symlinks")
    return directory


def read_build_policy(path):
    directory = trusted_directory(path.parent)
    fd = os.open(directory / path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as policy:
        facts = os.fstat(policy.fileno())
        need(facts.st_uid == 0 and stat.S_ISREG(facts.st_mode) and not facts.st_mode & 0o022, "Untrusted build policy")
        return json.load(policy)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("inputs", type=Path)
    parser.add_argument("expected", type=Path, help="root-owned independently trusted build policy")
    args = parser.parse_args()
    need(os.geteuid() == 0, "The image installer requires root")
    expected = read_build_policy(args.expected)
    need(not BASE.exists() and not CONFIG.exists() and not Path("/etc/gaia/azure-computer.json").exists()
         and not Path("/srv/gaia-data/machine-agent").exists(), "Image builder already has GAIA state")
    args.inputs = trusted_directory(args.inputs)
    for source in args.inputs.iterdir():
        facts = source.lstat()
        need(stat.S_ISREG(facts.st_mode) and facts.st_uid == 0 and not facts.st_mode & 0o022, "Unsafe image input")
    for filename, pin in ((AGENT_TEMPLATE, "agentTemplateSha256"), (UNIT, "unitSha256")):
        need(digest(args.inputs / filename) == expected[pin], "Public guest policy differs")
    template = json.loads((args.inputs / AGENT_TEMPLATE).read_text())
    check_images(template)
    with tempfile.TemporaryDirectory(prefix="gaia-image-", dir="/root") as temp:
        private = Path(temp)
        manifest = verified_payload(args.inputs, expected, private)
        need(manifest == expected["guestReleaseSha256"], "Selected manifest differs")
        install(private / "node", NODE, 0o555)
        CONFIG.mkdir(parents=True, mode=0o700)
        stage_release(private, str(uuid.UUID(expected["releaseId"])), manifest)
    install(args.inputs / AGENT_TEMPLATE, CONFIG.parent / "hosted-agent-template.json", 0o400)
    image = {field: expected[field] for field in ("audience", "endpoint", "guestReleaseSha256")}
    if expected.get("caSha256"):
        ca = args.inputs / "ca.crt"
        need(digest(ca) == expected["caSha256"], "Guest trust anchor differs")
        install(ca, CONFIG.parent / "hosted-ca.crt", 0o444)
        image["caFile"] = "/etc/gaia/hosted-ca.crt"
    (CONFIG.parent / "hosted-image.json").write_text(json.dumps(image))
    for name in ("verify-data.py", "hosted-guest.py"):
        install(HERE / name, Path("/usr/local/lib/gaia") / name, 0o555)
    system = Path("/etc/systemd/system")
    install(HERE / HOSTED_GUEST_UNIT, system / HOSTED_GUEST_UNIT, 0o644)
    install(args.inputs / UNIT, system / UNIT, 0o644)
    drop = system / (UNIT + ".d")
    drop.mkdir()
    (drop / "azure.conf").write_text(f"[Unit]\nRequires={HOSTED_GUEST_UNIT}\nAfter={HOSTED_GUEST_UNIT}\n[Service]\nExecStartPre=/usr/local/lib/gaia/verify-data.py\n")
    subprocess.run(["systemctl", "enable", HOSTED_GUEST_UNIT, UNIT], check=True)


if __name__ == "__main__":
    main()
