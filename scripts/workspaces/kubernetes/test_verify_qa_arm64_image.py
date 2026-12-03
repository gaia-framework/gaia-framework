"""Exercise the offline arm64 import verifier with a disposable signed OCI image."""

import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey


VERIFIER = Path(__file__).resolve().with_name("verify-qa-arm64-image.py")
REVISION = "1" * 40
MANIFEST_TYPE = "application/vnd.oci.image.manifest.v1+json"


def descriptor(data, media_type):
    return {"mediaType": media_type, "digest": "sha256:" + hashlib.sha256(data).hexdigest(), "size": len(data)}


def write_member(archive, name, data):
    member = tarfile.TarInfo(name)
    member.size = len(data)
    archive.addfile(member, io.BytesIO(data))


class VerifyQaArm64ImageTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.bundle = self.root / "bundle"
        self.bundle.mkdir()
        self.output = self.root / "pooled-arm64.tar"

        layer_buffer = io.BytesIO()
        with tarfile.open(fileobj=layer_buffer, mode="w") as archive:
            write_member(archive, "hello.txt", b"QA fixture")
        layer = layer_buffer.getvalue()
        self.layer = descriptor(layer, "application/vnd.oci.image.layer.v1.tar")
        config = json.dumps({"architecture": "arm64", "os": "linux",
                             "rootfs": {"type": "layers", "diff_ids": [self.layer["digest"]]}}).encode()
        config_entry = descriptor(config, "application/vnd.oci.image.config.v1+json")
        manifest = json.dumps({"schemaVersion": 2, "mediaType": MANIFEST_TYPE,
                               "config": config_entry, "layers": [self.layer]}).encode()
        self.manifest = descriptor(manifest, MANIFEST_TYPE)
        self.blobs = {self.layer["digest"]: layer, config_entry["digest"]: config,
                      self.manifest["digest"]: manifest}
        self.write_image()

        key = Ed25519PrivateKey.generate()
        public_key = key.public_key().public_bytes(serialization.Encoding.PEM,
                                                   serialization.PublicFormat.SubjectPublicKeyInfo)
        self.fingerprint = hashlib.sha256(public_key).hexdigest()
        (self.bundle / "public.pem").write_bytes(public_key)
        statement = json.dumps({
            "source": "gaia-framework/gaia-framework", "purpose": "GAIA disposable M8 image qualification",
            "revision": REVISION, "target": "pooled-headless", "platform": "linux/arm64",
            "digest": self.manifest["digest"], "config": config_entry["digest"], "layers": 1,
        }).encode()
        (self.bundle / "statement.json").write_bytes(statement)
        (self.bundle / "statement.sig").write_bytes(key.sign(statement))

    def write_image(self):
        with tarfile.open(self.bundle / "image.tar", mode="w") as archive:
            for digest, data in self.blobs.items():
                write_member(archive, "blobs/sha256/" + digest.split(":")[1], data)

    def verify(self, *extra_options):
        return subprocess.run([sys.executable, str(VERIFIER), str(self.bundle), "--revision", REVISION,
                               "--key-sha256", self.fingerprint, *extra_options],
                              cwd=self.root, capture_output=True, text=True, check=False, timeout=30)

    def test_signed_image_publishes_named_manifest_and_original_blobs(self):
        result = self.verify()
        self.assertEqual(result.returncode, 0, result.stderr)
        reference = "docker.io/gaia-m8-qa/pooled-headless@" + self.manifest["digest"]
        self.assertEqual(result.stdout.strip(), reference)
        with tarfile.open(self.output) as archive:
            index = json.load(archive.extractfile("index.json"))
            self.assertEqual(index["manifests"], [
                {**self.manifest, "annotations": {"io.containerd.image.name": reference}},
            ])
            self.assertEqual(json.load(archive.extractfile("oci-layout")), {"imageLayoutVersion": "1.0.0"})
            for digest, data in self.blobs.items():
                self.assertEqual(archive.extractfile("blobs/sha256/" + digest.split(":")[1]).read(), data)

    def test_changed_signature_does_not_publish_archive(self):
        path = self.bundle / "statement.sig"
        signature = bytearray(path.read_bytes())
        signature[0] ^= 1
        path.write_bytes(signature)
        result = self.verify()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Invalid QA statement signature", result.stderr)
        self.assertFalse(self.output.exists())

    def test_corrupt_layer_does_not_publish_archive(self):
        data = bytearray(self.blobs[self.layer["digest"]])
        data[-1] ^= 1
        self.blobs[self.layer["digest"]] = data
        self.write_image()
        result = self.verify()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Incorrect OCI blob contents", result.stderr)
        self.assertFalse(self.output.exists())

    def test_existing_archive_is_preserved(self):
        self.output.write_bytes(b"previous archive")
        result = self.verify()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.output.read_bytes(), b"previous archive")

    def test_removed_command_line_options_are_refused(self):
        for option in ("--openssl", "--output"):
            with self.subTest(option=option):
                result = self.verify(option, "unused")
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn("unrecognized arguments", result.stderr)
                self.assertFalse(self.output.exists())
                self.assertFalse((self.root / "unused").exists())


if __name__ == "__main__":
    unittest.main()
