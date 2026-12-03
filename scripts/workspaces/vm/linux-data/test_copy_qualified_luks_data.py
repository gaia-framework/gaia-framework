"""Linux checks for recovering the original encrypted DATA transfer without replaying it."""
import hashlib
import importlib.util
import os
from contextlib import ExitStack, contextmanager
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import uuid

if sys.platform == "linux":
    import fcntl
    spec = importlib.util.spec_from_file_location("copier", Path(__file__).with_name("copy-qualified-luks-data.py"))
    copier = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(copier)


@unittest.skipUnless(sys.platform == "linux", "the migration helper uses Linux block devices")
class InterruptedCopyTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.operation = self.root / "operation"
        self.operation.mkdir(mode=0o700)
        self.directory = os.open(self.operation, os.O_DIRECTORY)
        self.addCleanup(os.close, self.directory)
        self.size = 8 * 1024 * 1024
        self.source = self.root / "source"
        self.target = self.root / "target"
        self.data = {
            "version": 1, "purpose": "gaia-local-native-encrypted-data-copy-selection-v1",
            "migrationId": str(uuid.uuid4()), "logicalBytes": str(self.size),
            "sourceDevice": "/dev/disk/by-id/scsi-source", "sourceFilesystemUuid": str(uuid.uuid4()),
            "destinationDevice": "/dev/disk/by-id/scsi-target", "destinationRawBytes": str(self.size + 4096),
            "destinationLuksUuid": str(uuid.uuid4()), "destinationBootstrapFilesystemUuid": str(uuid.uuid4()),
            "destinationBootstrapPlaintextSha256": "a" * 64, "sourcePlaintextSha256": "b" * 64,
            **{field: "c" * 64 for field in copier.RECEIPTS},
        }
        self.digest = hashlib.sha256(copier.record_bytes(self.data)).hexdigest()
        copier.publish(self.directory, "selection.json", self.data)

    def selection(self, verify_only=True):
        def opened_directory(stack, _parts):
            directory = os.open(self.operation, os.O_DIRECTORY)
            stack.callback(os.close, directory)
            return directory

        with patch.object(copier.inventory, "open_directory", opened_directory), ExitStack() as stack:
            return copier.selection(stack, self.data["migrationId"], self.digest, verify_only)[2]

    @unittest.skipUnless(sys.platform == "linux" and os.geteuid() == 0, "migration records must be root-owned")
    def test_original_records_and_identity_are_preserved(self):
        with self.assertRaisesRegex(copier.inventory.InventoryRefused, "original copy intent"):
            self.selection()
        copier.publish(self.directory, "copy-intent.json", copier.copy_intent(self.data["migrationId"], self.digest))
        self.assertFalse(self.selection())
        with self.assertRaisesRegex(copier.inventory.InventoryRefused, "already entered"):
            self.selection(verify_only=False)
        copier.publish(self.directory, "copy-result.json", copier.copy_result(self.data, self.digest))
        original = {path.name: (path.stat().st_ino, path.read_bytes()) for path in self.operation.iterdir()}
        self.assertTrue(self.selection())
        self.assertTrue(self.selection())
        self.assertEqual(original, {path.name: (path.stat().st_ino, path.read_bytes()) for path in self.operation.iterdir()})
        with self.subTest("concurrent original writer"):
            fcntl.flock(self.directory, fcntl.LOCK_EX)
            try:
                with self.assertRaises(BlockingIOError):
                    self.selection()
            finally:
                fcntl.flock(self.directory, fcntl.LOCK_UN)
        with self.subTest("partially written result"):
            (self.operation / "copy-result.json").write_bytes(b"{")
            with self.assertRaisesRegex(copier.inventory.InventoryRefused, "Original copy result differs"):
                self.selection()
            self.assertEqual((self.operation / "copy-result.json").read_bytes(), b"{")
        with self.subTest("intent for a different selection"):
            wrong = copier.copy_intent(self.data["migrationId"], "0" * 64)
            (self.operation / "copy-intent.json").write_bytes(copier.record_bytes(wrong))
            with self.assertRaisesRegex(copier.inventory.InventoryRefused, "Original copy intent differs"):
                self.selection()

    @unittest.skipUnless(Path("/usr/sbin/mkfs.ext4").exists(), "ext4 utilities required")
    def test_interrupt_after_write_then_observe_without_writable_reopen(self):
        seed = self.root / "seed"
        seed.mkdir()
        (seed / "owner-file.txt").write_text("Survives the interrupted transfer.\n", encoding="utf-8")
        for path, fs_uuid, extra in (
                (self.source, self.data["sourceFilesystemUuid"], ["-d", str(seed)]),
                (self.target, self.data["destinationBootstrapFilesystemUuid"], [])):
            with path.open("wb") as file:
                file.truncate(self.size)
            subprocess.run(["/usr/sbin/mkfs.ext4", "-q", "-F", "-U", fs_uuid, *extra, str(path)], check=True)
        self.data["sourcePlaintextSha256"] = hashlib.sha256(self.source.read_bytes()).hexdigest()
        self.data["destinationBootstrapPlaintextSha256"] = hashlib.sha256(self.target.read_bytes()).hexdigest()
        self.digest = hashlib.sha256(copier.record_bytes(self.data)).hexdigest()
        (self.operation / "selection.json").write_bytes(copier.record_bytes(self.data))
        opened = []

        @contextmanager
        def mapped(*, readonly):
            opened.append(readonly)
            with self.target.open("rb" if readonly else "r+b") as file:
                yield file.fileno()

        with self.source.open("rb") as source, patch.object(copier, "mapped", mapped):
            def transfer(verify_only):
                copier.copy_and_verify(self.data, self.digest, self.directory, source.fileno(), (), verify_only)

            with patch.object(copier.fcntl, "ioctl", side_effect=InterruptedError):
                with self.assertRaises(InterruptedError):
                    transfer(False)
            self.assertEqual(opened, [False])
            intent = (self.operation / "copy-intent.json").read_bytes()
            with patch.object(os, "pwrite", side_effect=AssertionError("unexpected recovery write")):
                transfer(True)
                transfer(True)
            self.assertEqual(opened, [False, True, True])
            self.assertEqual(self.source.read_bytes(), self.target.read_bytes())
            self.assertEqual((self.operation / "copy-intent.json").read_bytes(), intent)
            self.assertFalse((self.operation / "copy-result.json").exists())
            with self.target.open("r+b") as target:
                target.seek(self.size - 1)
                target.write(b"X")
            changed = self.target.read_bytes()
            with self.assertRaisesRegex(copier.inventory.InventoryRefused, "Reopened destination plaintext differs"):
                transfer(True)
            self.assertEqual(self.target.read_bytes(), changed)


if __name__ == "__main__":
    unittest.main()
