#!/usr/bin/python3
"""Check the operator's Azure placement before the workspace machine starts."""

import json
import os
import stat
import subprocess
import sys
import urllib.request
from pathlib import Path


MOUNT = "/srv/gaia-data"
BINDING = "/etc/gaia/azure-computer.json"
METADATA = "http://169.254.169.254/metadata/instance/compute?api-version=2021-02-01"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def verify_placement(binding, compute):
    require(compute["vmId"].lower() == binding["vmId"].lower(), "Azure VM ID differs")
    disks = compute["storageProfile"]["dataDisks"]
    require(len(disks) == 1 and str(disks[0]["lun"]) == "0", "Expected one DATA disk at LUN 0")
    require(disks[0]["managedDisk"]["id"].lower() == binding["dataDiskId"].lower(),
            "Azure DATA disk ID differs")


class RefuseRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("Unexpected metadata redirect")


def verify():
    # These are deployment-owned inputs, outside the agent's writable config tree.
    with open(BINDING, "rb") as source:
        info = os.fstat(source.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022,
                "Unsafe Azure binding file")
        binding = json.load(source)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), RefuseRedirect())
    request = urllib.request.Request(METADATA, headers={"Metadata": "true"})
    with opener.open(request, timeout=5) as response:
        verify_placement(binding, json.loads(response.read(262144)))
    mount = json.loads(subprocess.check_output([
        "findmnt", "--json", "--mountpoint", MOUNT, "--output", "TARGET,FSTYPE,UUID,OPTIONS"
    ]))["filesystems"]
    require(len(mount) == 1 and mount[0]["target"] == MOUNT and mount[0]["fstype"] == "ext4",
            "Dedicated ext4 mount missing")
    require(mount[0]["uuid"] == binding["filesystemUuid"], "DATA UUID differs")
    require({"rw", "nodev", "nosuid"}.issubset(mount[0]["options"].split(",")),
            "DATA requires rw,nodev,nosuid mount options")
    lun = Path("/dev/disk/azure/scsi1/lun0").stat()
    require(stat.S_ISBLK(lun.st_mode) and lun.st_rdev == os.stat(MOUNT).st_dev,
            "Mounted filesystem does not belong to the recorded whole-disk LUN")


if __name__ == "__main__":
    try:
        verify()
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        sys.exit(f"GAIA Azure DATA admission failed: {error}")
