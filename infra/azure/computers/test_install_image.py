"""Check the image builder's local input trust boundary without provisioning a VM."""

import importlib.util
import os
from pathlib import Path
import sys
import tempfile
import unittest


@unittest.skipUnless(sys.platform == "linux" and os.geteuid() == 0, "requires a disposable root-owned Linux directory")
class BuildPolicyTest(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("installer", Path(__file__).with_name("install-image.py"))
        self.installer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.installer)
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(dir="/root")))
        self.policy = self.root / "policy.json"
        self.policy.write_text('{"version": "1.0.0"}')
        self.policy.chmod(0o400)

    def test_reads_private_policy(self):
        self.assertEqual(self.installer.read_build_policy(self.policy), {"version": "1.0.0"})

    def test_requires_trusted_directory_chain(self):
        self.root.chmod(0o770)
        with self.assertRaises(ValueError):
            self.installer.read_build_policy(self.policy)

    def test_requires_direct_input_and_policy_paths(self):
        inputs = self.root / "inputs"
        inputs.mkdir()
        alias = self.root / "alias"
        alias.symlink_to(inputs, target_is_directory=True)
        with self.assertRaises(ValueError):
            self.installer.trusted_directory(alias)

        linked = self.root / "linked-policy.json"
        linked.symlink_to(self.policy)
        with self.assertRaises(OSError):
            self.installer.read_build_policy(linked)
