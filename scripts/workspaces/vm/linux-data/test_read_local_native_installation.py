"""Focused failures for offline first-retirement validation. These tests require no VHDX or credentials."""
import hashlib
import importlib.util
import pathlib
import unittest
from unittest.mock import Mock, patch

SOURCE = pathlib.Path(__file__).with_name("read-local-native-installation.py")
spec = importlib.util.spec_from_file_location("offline_inspection", SOURCE)
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)


class FirstRetirementTest(unittest.TestCase):
    def test_unrecognized_phase_is_never_read(self):
        activation = "bb5fa030-3d37-43bb-9fb0-07872438a3f0"
        expected = {suffix: activation + "." + suffix + ".json" for suffix in ("header", "arm", "active")}
        publication = {"activationId": activation, "nativeReady": {"originalDurableArmSha256": "1"*64},
                       "nativeActiveReceipt": {"originalDurableActiveSha256": "2"*64}}
        names = ["unrecognized.json", *expected.values()]
        with patch.object(reader, "directory_names", return_value=names), patch.object(reader, "checked_json") as read:
            with self.assertRaises(reader.InventoryRefused):
                reader.retained_capacity_digest(None, "/machine-agent", {"nativePublication": publication})
            read.assert_not_called()

    def test_substituted_arm_cannot_become_the_new_baseline(self):
        activation = "bb5fa030-3d37-43bb-9fb0-07872438a3f0"
        header = {"activationId": activation}
        records = {kind: {"activationId": activation, "kind": kind, "version": 1,
                          "profile": "gaia-original-native-capacity-phase-v1"}
                   for kind in ("header", "arm", "active")}
        records["header"]["header"] = header
        payload = {key:reader.compact_line(record) for key, record in records.items()}
        names = sorted(activation + "." + key + ".json" for key in records)
        publication = {"activationId":activation, "header":header,
                       "nativeReady":{"originalDurableArmSha256":hashlib.sha256(payload["arm"]).hexdigest()},
                       "nativeActiveReceipt":{"originalDurableActiveSha256":hashlib.sha256(payload["active"]).hexdigest()}}
        def observe(_guest, path, private):
            self.assertTrue(private)
            key = path.split(".")[-2]
            return records[key],payload[key]
        with patch.object(reader, "directory_names", return_value=names), patch.object(reader, "checked_json", side_effect=observe):
            result = reader.retained_capacity_digest(None,"/machine-agent",{"nativePublication":publication})
            expected = [{"name":n,"sha256":hashlib.sha256(payload[n.split(".")[-2]]).hexdigest()} for n in names]
            self.assertEqual(result, reader.metadata_digest(expected))
            payload["arm"] = payload["arm"] + b"\n"
            with self.assertRaises(reader.InventoryRefused):
                reader.retained_capacity_digest(None,"/machine-agent",{"nativePublication":publication})

    def test_restart_inventory_never_opens_private_container_configuration(self):
        container_id = "a"*64
        policy = {"Name":"no","MaximumRetryCount":0}
        host_config = {"RestartPolicy":policy,"AutoRemove":False}
        guest = Mock()
        with patch.object(reader,"directory_names",side_effect=[[container_id],[]]), \
             patch.object(reader,"checked_json",return_value=(host_config,None)) as read:
            inventory = reader.closed_docker_inventory(guest)
            self.assertEqual(inventory,[{"id":container_id,"restartPolicySha256":reader.metadata_digest({
                "restartPolicy":policy,"autoRemove":False})}])
            read.assert_called_once_with(guest,"/var/lib/docker/containers/"+container_id+"/hostconfig.json",262144)
        for replacement in ({"RestartPolicy":{"Name":"always","MaximumRetryCount":0},"AutoRemove":False},
                            {"RestartPolicy":policy,"AutoRemove":True}):
            with patch.object(reader,"directory_names",return_value=[container_id]), \
                 patch.object(reader,"checked_json",return_value=(replacement,None)), self.assertRaises(reader.InventoryRefused):
                reader.closed_docker_inventory(guest)


if __name__ == "__main__":
    unittest.main()
