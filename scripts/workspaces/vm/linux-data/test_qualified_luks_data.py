"""Unit coverage for the native and Hyper-V secondary SCSI identifiers."""
import importlib.util
import io
import os
import pathlib
import stat
import unittest
from unittest.mock import MagicMock, Mock, patch

spec = importlib.util.spec_from_file_location("qualified_luks", pathlib.Path(__file__).with_name("qualified-luks-data.py"))
luks = importlib.util.module_from_spec(spec)
spec.loader.exec_module(luks)


class SelectedScsiIdentityTest(unittest.TestCase):
    real = bytes.fromhex("4d534654202020207d48cc7166acf14988fcb78791660eda")
    scratch = bytes.fromhex("4d53465420202020b5691e051e4a154b8770b820f8f2e411")

    @staticmethod
    def page(*descriptors):
        body = b"".join(descriptors)
        return b"\0\x83" + len(body).to_bytes(2, "big") + body

    @staticmethod
    def descriptor(identifier):
        return b"\x01\x01\0\x18" + identifier

    def selected(self, identifier, serial, page, *, primary_device=17, listed=True, selected_serial=None):
        alias, primary, device = MagicMock(), MagicMock(), Mock()
        alias.name = "scsi-" + (selected_serial or ("1" + identifier.hex()))
        alias.__str__.return_value = "/dev/disk/by-id/" + alias.name
        primary.__str__.return_value = "/dev/disk/by-id/scsi-" + serial
        alias.with_name.return_value = primary
        primary.is_symlink.return_value = True
        primary.stat.return_value.st_rdev = primary_device
        device.stat.return_value.st_rdev = alias.stat.return_value.st_rdev = 17
        block = MagicMock()
        block.__truediv__.return_value.read_text.return_value = "8:17\n"
        block.__truediv__.return_value.open.return_value = io.BytesIO(page)
        props = {"DEVTYPE": "disk", "ID_SERIAL": serial, "DEVLINKS": str(primary) + (" " + str(alias) if listed else "")}
        with patch.object(luks.os, "major", return_value=8, create=True), patch.object(luks.os, "minor", return_value=17, create=True):
            luks.check_scsi_alias(alias, device, block, props)
        return block

    def test_both_observed_full_designators_and_preferred_names(self):
        for identifier, serial in ((self.real, "3600224807d48cc7166acb78791660eda"),
                                   (self.scratch, "360022480b5691e051e4ab820f8f2e411")):
            with self.subTest(serial=serial):
                self.selected(identifier, serial, self.page(self.descriptor(identifier)))
                untouched = self.selected(identifier, serial, b"", selected_serial=serial)
                untouched.__truediv__.assert_not_called()

    def test_secondary_requires_membership_same_device_and_full_lu_designator(self):
        serial = "360022480b5691e051e4ab820f8f2e411"
        good = self.descriptor(self.scratch)
        wrong = bytearray(self.scratch)
        wrong[14] ^= 1   # A byte absent from the preferred ID.
        for page, options in (
            (self.page(self.descriptor(wrong)), {}),
            (self.page(b"\x01\x11" + good[2:]), {}),  # target port instead of logical unit
            (self.page(b"\x02\x01" + good[2:]), {}),  # wrong code set
            (self.page(good, self.descriptor(self.real)), {}),
            (self.page(good)[:-1], {}),
            (self.page(good, b"\x01\x01\0\x18x"), {}),
            (self.page(good), {"listed": False}),
            (self.page(good), {"primary_device": 18}),
        ):
            with self.subTest(page=page.hex(), options=options), self.assertRaises(ValueError):
                self.selected(self.scratch, serial, page, **options)


@unittest.skipUnless(os.name == "posix", "Linux block-device flags")
class IdleDeviceTest(unittest.TestCase):
    def setUp(self):
        self.block = MagicMock()
        (self.block / "dev").read_text.return_value = "8:17\n"
        self.device = pathlib.Path("/dev/sdb1")
        self.enterContext(patch.object(pathlib.Path, "read_text", return_value=""))
        self.open = self.enterContext(patch.object(os, "open", return_value=42))
        self.close = self.enterContext(patch.object(os, "close"))
        self.fstat = self.enterContext(patch.object(os, "fstat"))
        self.fstat.return_value = Mock(st_mode=stat.S_IFBLK, st_rdev=os.makedev(8, 17))

    def test_claims_only_selected_disk_and_releases_probe(self):
        luks.check_idle(self.block, self.device)
        self.open.assert_called_once_with(self.device, os.O_RDONLY | os.O_NONBLOCK | os.O_EXCL | os.O_NOFOLLOW)
        self.close.assert_called_once_with(42)

    def test_refuses_busy_device_without_releasing_any_handle(self):
        self.open.side_effect = OSError("device busy")
        with self.assertRaises(OSError):
            luks.check_idle(self.block, self.device)
        self.close.assert_not_called()

    def test_reuses_copiers_original_claim_and_rejects_changed_identity(self):
        self.fstat.return_value.st_rdev = os.makedev(8, 18)
        with self.assertRaisesRegex(ValueError, "identity changed"):
            luks.check_idle(self.block, self.device, held_exclusive_fd=43)
        self.fstat.assert_called_once_with(43)
        self.open.assert_not_called()
        self.close.assert_not_called()


if __name__ == "__main__":
    unittest.main()
