"""Verify and name the signed arm64 qualification image for an offline K3s import."""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import tarfile
import tempfile

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest_bytes(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def small_file(path, limit):
    with path.open("rb") as handle:
        raw = handle.read(limit + 1)
    require(len(raw) <= limit, "Oversized metadata")
    return raw


def verified_statement(bundle, fingerprint):
    key_bytes = small_file(bundle / "public.pem", 8192)
    require(hashlib.sha256(key_bytes).hexdigest() == fingerprint.lower(), "Untrusted QA signer")
    key = load_pem_public_key(key_bytes)
    require(isinstance(key, Ed25519PublicKey), "Expected an Ed25519 QA signer")
    body = small_file(bundle / "statement.json", 65536)
    signature = small_file(bundle / "statement.sig", 64)
    try:
        key.verify(signature, body)
    except InvalidSignature as error:
        raise ValueError("Invalid QA statement signature") from error
    return json.loads(body)


class HashingReader:
    def __init__(self, source):
        self.source = source
        self.hash = hashlib.sha256()

    def read(self, length):
        data = self.source.read(length)
        self.hash.update(data)
        return data


def main():
    parser = argparse.ArgumentParser(description=__doc__, epilog="Creates pooled-arm64.tar in the current directory.")
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--key-sha256", required=True, help="independently supplied SHA-256 of public.pem bytes")
    args = parser.parse_args()
    require(re.fullmatch(r"[a-f0-9]{40}", args.revision), "Expected full lowercase Git revision")
    signed = verified_statement(args.bundle, args.key_sha256)
    expected = {"source": "gaia-framework/gaia-framework", "purpose": "GAIA disposable M8 image qualification",
                "revision": args.revision, "target": "pooled-headless", "platform": "linux/arm64"}
    require(all(signed.get(k) == v for k, v in expected.items()), "Wrong release, purpose, target or platform")
    ref = "docker.io/gaia-m8-qa/pooled-headless@" + signed["digest"]
    with tarfile.open(args.bundle / "image.tar") as source:
        def blob(digest):
            require(re.fullmatch(r"sha256:[a-f0-9]{64}", digest), "Bad OCI digest")
            name = "blobs/sha256/" + digest[7:]
            member = source.getmember(name)
            require(member.isreg(), "Expected regular OCI blob")
            return name, member, source.extractfile(member)

        def checked_json(digest):
            _, member, stream = blob(digest)
            with stream:
                require(member.size <= 4 * 1024 * 1024, "Oversized OCI metadata")
                data = stream.read()
            require(digest_bytes(data) == digest, "OCI metadata differs from its digest")
            return json.loads(data), len(data)

        manifest, size = checked_json(signed["digest"])
        require(manifest["config"]["digest"] == signed["config"], "Image config differs from signed statement")
        config, _ = checked_json(signed["config"])
        require((config["architecture"], config["os"]) == ("arm64", "linux"), "Wrong image architecture")
        require(len(manifest["layers"]) == signed["layers"], "Layer count differs")
        descriptor = {"mediaType": manifest["mediaType"], "digest": signed["digest"], "size": size,
                      "annotations": {"io.containerd.image.name": ref}}
        # Publish the new local file only after every referenced byte has been verified.
        with tempfile.TemporaryDirectory(dir=".") as stage:
            archive = Path(stage) / "verified.tar"
            with tarfile.open(archive, mode="x") as out:
                for filename, doc in (("index.json", {"schemaVersion": 2, "manifests": [descriptor]}),
                                      ("oci-layout", {"imageLayoutVersion": "1.0.0"})):
                    raw = json.dumps(doc).encode()
                    item = tarfile.TarInfo(filename)
                    item.size = len(raw)
                    out.addfile(item, io.BytesIO(raw))
                for entry in [descriptor, manifest["config"], *manifest["layers"]]:
                    name, member, stream = blob(entry["digest"])
                    require(member.size == entry["size"], "Incorrect OCI blob size")
                    item = tarfile.TarInfo(name)
                    item.size = member.size
                    with stream:
                        reader = HashingReader(stream)
                        out.addfile(item, reader)
                        require("sha256:" + reader.hash.hexdigest() == entry["digest"], "Incorrect OCI blob contents")
            os.link(archive, "pooled-arm64.tar")
    print(ref)


if __name__ == "__main__":
    main()
