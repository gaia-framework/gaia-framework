import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { chmod, chown, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkspaceBinding, WorkspaceConnectionAuthority } from '@gaia-framework/workspace-machine-protocol';
import { ManagedWorkspaceStorage } from './ManagedWorkspaceStorage.js';

const rootLinux = process.platform === 'linux' && process.getuid?.() === 0;
async function fixture(run: (root: string, storage: ManagedWorkspaceStorage) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'gaia-machine-storage-'));
  const storage = new ManagedWorkspaceStorage({ async verify() { return { mountpoint: root, filesystemUuid: randomUUID(),
    mountId: 1, device: '8:16', availableBytes: 10_000_000_000n, observedAt: new Date().toISOString() }; } });
  let passed = false;
  try { await run(root, storage); passed = true; }
  finally {
    if (passed) await rm(root, { recursive: true, force: true });
    else console.log(JSON.stringify({ kind: 'machine-storage-test-failure', root, retained: true }));
  }
}

function binding(): WorkspaceBinding { return { machineId: randomUUID(), computerId: randomUUID(), userId: 'owner',
  assignmentGeneration: 1, workspaceId: randomUUID(), workspaceGeneration: 1 }; }

function authority(one: WorkspaceBinding): WorkspaceConnectionAuthority { return { workspaceId: one.workspaceId, generation: one.workspaceGeneration,
  token: 'PRIVATE_ACCESS'.repeat(4), refreshToken: 'PRIVATE_REFRESH'.repeat(4), expiresAt: new Date(Date.now() + 60_000).toISOString(),
  httpUrl: 'https://callback.example', websocketUrl: 'wss://callback.example/runner' }; }

test('separates original files and protected authority, retains bytes for a new generation and checks deletion ownership', { skip: !rootLinux }, async () => fixture(async (_root, storage) => {
  const one = binding(), paths = await storage.prepare(one, authority(one));
  assert.equal((await lstat(paths.root)).uid, 0); assert.equal((await lstat(paths.state)).uid, 1000);
  const file = await lstat(join(paths.state, 'connection.json')); assert.equal(file.mode & 0o777, 0o600); assert.equal(file.uid, 1000);
  assert.equal(JSON.parse(await readFile(join(paths.state, 'connection.json'), 'utf8')).token, authority(one).token);
  assert(!(await readFile(join(paths.root, 'owner.json'), 'utf8')).includes('PRIVATE_'));
  const two = { ...one, workspaceGeneration: 2 }, replacement = await storage.prepare(two, authority(two));
  assert.equal(paths.files, replacement.files); assert.equal(paths.state, replacement.state); assert.notEqual(paths.socket, replacement.socket);
  await assert.rejects(storage.delete({ ...two, userId: 'other' }), /owner conflict/);
  await storage.delete(two); await assert.rejects(lstat(paths.root), { code: 'ENOENT' });
}));

test('refuses replaceable storage roots, aliased parents and adopting unmarked existing directories', { skip: !rootLinux }, async () => fixture(async (root, storage) => {
  await chown(root, 1000, 1000); await assert.rejects(storage.verify(), /non-root/); await chown(root, 0, 0);
  await chmod(root, 0o777); await assert.rejects(storage.verify(), /non-root/); await chmod(root, 0o700);
  const one = binding(), parent = join(root, 'managed-workspaces'); await mkdir(parent, { mode: 0o700 });
  await mkdir(join(parent, one.workspaceId), { mode: 0o700 });
  await assert.rejects(storage.prepare(one, authority(one)), { code: 'ENOENT' });
  const two = binding(); await symlink(root, join(parent, two.workspaceId), 'dir');
  await assert.rejects(storage.prepare(two, authority(two)), /unsafe/);
  await assert.rejects(storage.prepare(one, { ...authority(one), generation: 2 }), /does not match/);
}));

test('retains declared workload home across generations without granting it supervisor authority', { skip: !rootLinux }, async () => fixture(async (_root, storage) => {
  const one = binding(), paths = await storage.prepare(one, authority(one));
  assert.equal((await lstat(paths.home)).uid, 1000);
  assert.equal((await lstat(paths.home)).mode & 0o777, 0o700);
  assert.notEqual(paths.home, paths.files); assert.notEqual(paths.home, paths.state);
  await writeFile(join(paths.home, 'settings.json'), '{"retained":true}');
  const two = { ...one, workspaceGeneration: 2 }, replacement = await storage.prepare(two, authority(two));
  assert.equal(replacement.home, paths.home);
  assert.equal(await readFile(join(replacement.home, 'settings.json'), 'utf8'), '{"retained":true}');
  await assert.rejects(readFile(join(replacement.home, 'connection.json')), { code: 'ENOENT' });
  await assert.rejects(storage.prepare({ ...two, userId: 'another-owner' }, authority(two)), /owner conflict/);
  await storage.delete(two); await assert.rejects(lstat(paths.home), { code: 'ENOENT' });
}));

test('refuses an aliased or publicly writable retained home before replacing supervisor authority', { skip: !rootLinux }, async () => fixture(async (_root, storage) => {
  const one = binding(), paths = await storage.prepare(one, authority(one));
  const original = await readFile(join(paths.state, 'connection.json'), 'utf8');
  await chmod(paths.home, 0o777);
  const two = { ...one, workspaceGeneration: 2 };
  await assert.rejects(storage.prepare(two, authority(two)), /unsafe/);
  assert.equal(await readFile(join(paths.state, 'connection.json'), 'utf8'), original);
  await chmod(paths.home, 0o700); await rm(paths.home, { recursive: true });
  await symlink(paths.state, paths.home, 'dir');
  await assert.rejects(storage.prepare(two, authority(two)), /unsafe/);
  assert.equal(await readFile(join(paths.state, 'connection.json'), 'utf8'), original);
}));

test('the installed service private umask still permits only the supervisor to read its mounted public CA', { skip: !rootLinux }, async () => fixture(async (_root, storage) => {
  const previous = process.umask(0o077);
  try {
    const one = binding(), paths = await storage.prepare(one, { ...authority(one),
      caPem: '-----BEGIN CERTIFICATE-----\nQQ==\n-----END CERTIFICATE-----' });
    const ca = await lstat(paths.ca), secret = await lstat(join(paths.state, 'connection.json'));
    assert.equal(ca.uid, 0); assert.equal(ca.mode & 0o777, 0o644);
    assert.equal(secret.uid, 1000); assert.equal(secret.mode & 0o777, 0o600);
    assert.equal((await lstat(paths.root)).mode & 0o777, 0o700);
  } finally { process.umask(previous); }
}));
