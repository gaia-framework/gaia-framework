// Opt-in owned-VM acceptance helper. This is not a production backup/restore command.
import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { open, lstat, realpath, mkdir, readdir, readFile, rename } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

interface InventoryEntry {
  path: string;
  mode: number;
  uid: number;
  gid: number;
  kind: 'directory' | 'stale-socket' | 'file';
  size?: number;
  sha256?: string;
}

assert.equal(process.env.GAIA_RUN_MACHINE_QUIESCED_RESTORE, 'true');
assert(process.platform === 'linux' && process.getuid?.() === 0);
process.umask(0o077);
assert.equal(process.argv.length, 5);
const [attempt, workspaceId, phase] = process.argv.slice(2);
for (const value of [attempt, workspaceId]) assert.match(value, /^[a-f0-9-]{36}$/);
assert(['backup', 'restore'].includes(phase));
const data = '/srv/gaia-data-packaging-6bbd7d94',
  machineId = 'b2c864a2-1f3f-4a2d-b5d9-344a55f41129';
const parent = join(data, 'qualification-backup-restore'),
  backup = join(parent, attempt);
const roots = ['machine-agent', 'managed-workspaces/' + workspaceId];
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const command = (file: string, args: string[]) =>
  execFileSync(file, args, { maxBuffer: 64 * 1024 ** 2, timeout: 120_000 }).toString();
const gate = await lock('release.lock');
try {
  const agent = await lock('agent.lock');
  try {
    await run();
  } finally {
    await agent.close();
  }
} finally {
  await gate.close();
}

async function run() {
  await directory(data, 0o711);
  await verifyDisk();
  await noWriters();
  const owner = JSON.parse(await readFile(join(data, roots[1], 'owner.json'), 'utf8'));
  assert.deepEqual(owner, {
    machineId,
    computerId: 'a318dab2-9c2c-456e-a20a-6544a1e22c12',
    userId: '3eaa2b38-678f-4ac1-a7c5-314bbd6c9da1',
    assignmentGeneration: 1,
    workspaceId,
  });
  if (phase === 'backup') await capture();
  else await restore();
}

async function verifyDisk() {
  const value = JSON.parse(
    command('/usr/bin/findmnt', ['--json', '--mountpoint', data, '--output', 'TARGET,FSTYPE,UUID,OPTIONS']),
  ).filesystems;
  assert.equal(value.length, 1);
  assert.equal(value[0].target, data);
  assert.equal(value[0].fstype, 'ext4');
  assert.equal(value[0].uuid, 'e7415423-e3c2-4193-a41b-8f71784e9ee5');
  for (const option of ['nodev', 'nosuid']) assert(value[0].options.split(',').includes(option));
}

async function noWriters() {
  const ids = command('/usr/bin/docker', [
    'ps',
    '-aq',
    '--no-trunc',
    '--filter',
    'label=gaia.machine.id=' + machineId,
  ])
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  for (const id of ids) {
    assert.match(id, /^[a-f0-9]{64}$/);
    const item = JSON.parse(command('/usr/bin/docker', ['inspect', id]))[0];
    assert(!item.State.Running && item.State.Pid === 0);
  }
  const active = command('/usr/bin/systemctl', [
    'show',
    'gaia-workspace-machine-agent',
    '--property=ActiveState',
    '--value',
  ]).trim();
  assert.equal(active, 'inactive');
}

async function directory(path: string, mode: number) {
  const info = await lstat(path);
  assert(info.isDirectory() && !info.isSymbolicLink() && info.uid === 0 && (info.mode & 0o7777) === mode);
  assert.equal(await realpath(path), path);
}

async function lock(name: string) {
  const root = '/run/gaia-workspace-machine-agent/runtime';
  await directory(dirname(root), 0o700);
  await directory(root, 0o700);
  const file = await open(join(root, name), constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    assert(
      info.isFile() && info.uid === 0 && info.nlink === 1 && info.size === 0 && (info.mode & 0o7777) === 0o600,
    );
    execFileSync('/usr/bin/flock', ['--exclusive', '--nonblock', '3'], {
      stdio: ['ignore', 'ignore', 'ignore', file.fd],
      timeout: 5000,
    });
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function inventory() {
  const records: InventoryEntry[] = [];
  for (const relative of roots) await visit(relative, records);
  return records;
}

async function visit(relative: string, records: InventoryEntry[]) {
  const path = join(data, relative),
    info = await lstat(path);
  assert(!info.isSymbolicLink() && (info.uid === 0 || info.uid === 1000));
  assert.equal(await realpath(path), path);
  const row = { path: relative, mode: info.mode & 0o7777, uid: info.uid, gid: info.gid };
  if (info.isDirectory()) {
    records.push({ ...row, kind: 'directory' });
    for (const name of (await readdir(path)).sort()) {
      await visit(relative + '/' + name, records);
    }
    return;
  }
  if (info.isSocket()) {
    assert(new RegExp('^managed-workspaces/' + workspaceId + '/socket-[1-9][0-9]*/action[.]sock$').test(relative));
    records.push({ ...row, kind: 'stale-socket' });
    return;
  }
  assert(info.isFile() && info.nlink === 1 && info.size <= 64 * 1024 ** 2);
  records.push({ ...row, kind: 'file', size: info.size, sha256: sha(await readFile(path)) });
}

async function capture() {
  await mkdir(parent, { mode: 0o700 }).catch((error) => {
    if (error.code !== 'EEXIST') throw error;
  });
  await directory(parent, 0o700);
  await mkdir(backup, { mode: 0o700 });
  await directory(backup, 0o700);
  const records = await inventory(),
    archive = join(backup, 'data.tar');
  const excludes = records.filter((row) => row.kind === 'stale-socket').map((row) => '--exclude=' + row.path);
  command('/usr/bin/tar', [
    '--create',
    '--file',
    archive,
    '--numeric-owner',
    ...excludes,
    '--directory',
    data,
    ...roots,
  ]);
  const file = await open(archive, 'r+');
  try {
    await file.chmod(0o600);
    await file.sync();
  } finally {
    await file.close();
  }
  assert.deepEqual(await inventory(), records);
  const identity = await lstat(join(data, roots[0], 'identity/machine.json'));
  await exclusive('snapshot.json', {
    attempt,
    workspaceId,
    archiveSha256: sha(await readFile(archive)),
    records,
    identityInode: identity.ino,
    sourceDev: identity.dev,
  });
  console.log(
    JSON.stringify({ phase, attempt, workspaceId, records: records.length, staleSocketsOmitted: excludes.length }),
  );
}

async function restore() {
  await directory(parent, 0o700);
  await directory(backup, 0o700);
  const snapshot = JSON.parse(await readFile(join(backup, 'snapshot.json'), 'utf8'));
  assert.equal(snapshot.attempt, attempt);
  assert.equal(snapshot.workspaceId, workspaceId);
  assert.equal(sha(await readFile(join(backup, 'data.tar'))), snapshot.archiveSha256);
  const before = await inventory();
  assert.deepEqual(before, snapshot.records);
  await exclusive('restore-prepared.json', { attempt, workspaceId, archiveSha256: snapshot.archiveSha256 });
  await rename(join(data, roots[0]), join(backup, 'original-machine-agent'));
  await rename(join(data, roots[1]), join(backup, 'original-workspace'));
  command('/usr/bin/tar', [
    '--extract',
    '--file',
    join(backup, 'data.tar'),
    '--directory',
    data,
    '--same-owner',
    '--same-permissions',
    '--keep-old-files',
  ]);
  const restored = await inventory();
  assert.deepEqual(
    restored,
    before.filter((row) => row.kind !== 'stale-socket'),
  );
  const identity = await lstat(join(data, roots[0], 'identity/machine.json'));
  assert.notEqual(identity.ino, snapshot.identityInode);
  assert.equal(identity.dev, snapshot.sourceDev);
  command('/usr/bin/sync', ['--file-system', data]);
  await exclusive('restore-completed.json', {
    attempt,
    workspaceId,
    archiveSha256: snapshot.archiveSha256,
    restoredIdentityInode: identity.ino,
    originalIdentityInode: snapshot.identityInode,
    records: restored.length,
  });
  console.log(JSON.stringify({ phase, attempt, workspaceId, records: restored.length, actualNewInode: true }));
}

async function exclusive(name: string, value: unknown) {
  const file = await open(join(backup, name), 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(value, null, 2));
    await file.sync();
  } finally {
    await file.close();
  }
  const dir = await open(backup, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}
