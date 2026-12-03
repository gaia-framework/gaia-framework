import assert from 'node:assert/strict';
import test from 'node:test';
import { lstat, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { assertDiskConfig, parseDiskMount, RetainedDataDisk } from './RetainedDataDisk.js';

const config = { mountpoint: '/srv/gaia-data', filesystemUuid: '11339900-aaaa-bbbb-cccc-123456789abc', minimumAvailableBytes: 1_073_741_824 };
const mount = { target: config.mountpoint, fstype: 'ext4', uuid: config.filesystemUuid,
  fsroot: '/', options: 'rw,relatime', id: 35, 'maj:min': '8:16' };
const report = (value: unknown) => JSON.stringify({ filesystems: [value] });

test('qualifies an operator-selected real retained disk and rejects wrong identity or insufficient capacity', {
  skip: process.platform !== 'linux' || !process.env.GAIA_RETAINED_DISK_TEST_UUID,
}, async () => {
  const selected = { mountpoint: process.env.GAIA_RETAINED_DISK_TEST_MOUNT ?? '/srv/gaia-data',
    filesystemUuid: process.env.GAIA_RETAINED_DISK_TEST_UUID!, minimumAvailableBytes: 1_073_741_824 };
  const observed = await new RetainedDataDisk(selected).verify();
  assert.equal(observed.filesystemUuid, selected.filesystemUuid.toLowerCase());
  assert(observed.availableBytes >= BigInt(selected.minimumAvailableBytes));
  const wrongUuid = selected.filesystemUuid === config.filesystemUuid
    ? '99999999-aaaa-bbbb-cccc-123456789abc' : config.filesystemUuid;
  await assert.rejects(new RetainedDataDisk({ ...selected, filesystemUuid: wrongUuid }).verify(), /storage_identity_mismatch/);
  await assert.rejects(new RetainedDataDisk({ ...selected, minimumAvailableBytes: Number.MAX_SAFE_INTEGER }).verify(), /storage_capacity_unavailable/);
});

test('binds an exact retained ext4 mount identity and explicit capacity reserve', () => {
  assert.deepEqual(parseDiskMount(report(mount), config), { mountpoint: config.mountpoint,
    filesystemUuid: config.filesystemUuid, mountId: 35, device: '8:16' });
  for (const changed of [{ uuid: '99999999-aaaa-bbbb-cccc-123456789abc' }, { target: '/' },
    { fsroot: '/workspaces' }, { fstype: 'overlay' }, { options: 'ro,relatime' }, { id: 0 }, { 'maj:min': 'other' }]) {
    assert.throws(() => parseDiskMount(report({ ...mount, ...changed }), config), /storage_/);
  }
  assert.throws(() => parseDiskMount('{"filesystems":[]}', config), /storage_mount_unavailable/);
  for (const mountpoint of ['/', '/srv/../data', '/srv/data/', 'relative', '/srv/\nvalue']) {
    assert.throws(() => assertDiskConfig({ ...config, mountpoint }), /mountpoint/);
  }
  assert.throws(() => assertDiskConfig({ ...config, minimumAvailableBytes: 0 }), /reserve/);
});

test('a missing retained disk never becomes an OS-disk directory, and symlink mountpoints fail closed', { skip: process.platform !== 'linux' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-data-disk-'));
  try {
    const actual = await promisify(execFile)('/usr/bin/findmnt', ['--json', '--mountpoint', '/', '--output', 'TARGET,FSTYPE,UUID,FSROOT,OPTIONS,ID,MAJ:MIN']);
    assert.equal(JSON.parse(actual.stdout).filesystems[0].target, '/');
    const missing = join(directory, 'missing');
    await assert.rejects(new RetainedDataDisk({ ...config, mountpoint: missing }).verify());
    await assert.rejects(lstat(missing), { code: 'ENOENT' });
    // An ordinary existing directory is not a mount, even if an operator copied an identity marker into it.
    await assert.rejects(new RetainedDataDisk({ ...config, mountpoint: directory }).verify());
    const linked = join(directory, 'linked'); await symlink(directory, linked, 'dir');
    await assert.rejects(new RetainedDataDisk({ ...config, mountpoint: linked }).verify(), /storage_path_unsafe/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
