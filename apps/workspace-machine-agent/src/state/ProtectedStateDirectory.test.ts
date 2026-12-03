import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, lstat, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ProtectedStateDirectory } from './ProtectedStateDirectory.js';

test('enforces private POSIX directory and file modes without repairing unsafe existing paths silently', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-protected-state-'));
  try {
    const state = new ProtectedStateDirectory(root); await state.initialize();
    await state.create('identity', 'key.json', 'PRIVATE_TEST');
    assert.equal((await lstat(join(root, 'identity'))).mode & 0o777, 0o700);
    assert.equal((await lstat(join(root, 'identity', 'key.json'))).mode & 0o777, 0o600);
    await chmod(join(root, 'identity', 'key.json'), 0o644);
    await assert.rejects(state.read('identity', 'key.json'), /permissions/);
    await chmod(root, 0o755);
    await assert.rejects(state.initialize(), /permissions/);
    assert.equal((await lstat(root)).mode & 0o777, 0o755);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rejects symlink state directories and files', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-protected-state-'));
  const target = await mkdtemp(join(tmpdir(), 'gaia-protected-target-'));
  try {
    const state = new ProtectedStateDirectory(root); await state.initialize();
    await symlink(target, join(root, 'escaped'), 'dir');
    await assert.rejects(state.read('escaped', 'value.json'), /private directory/);
    await mkdir(join(root, 'identity'), { mode: 0o700 });
    await writeFile(join(target, 'value.json'), 'TARGET');
    await symlink(join(target, 'value.json'), join(root, 'identity', 'value.json'));
    await assert.rejects(state.read('identity', 'value.json'));
  } finally { await rm(root, { recursive: true, force: true }); await rm(target, { recursive: true, force: true }); }
});

test('rejects an aliased parent before creating private state outside the configured path', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-protected-parent-'));
  const target = await mkdtemp(join(tmpdir(), 'gaia-protected-other-'));
  try {
    const alias = join(root, 'alias'); await symlink(target, alias, 'dir');
    const state = new ProtectedStateDirectory(join(alias, 'must-not-create'));
    await assert.rejects(state.initialize(), /unsafe ancestor/);
    await assert.rejects(lstat(join(target, 'must-not-create')), { code: 'ENOENT' });
  } finally { await rm(root, { recursive: true, force: true }); await rm(target, { recursive: true, force: true }); }
});

test('refuses a private FIFO without waiting for a writer', { skip: process.platform !== 'linux', timeout: 5000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-protected-fifo-'));
  try {
    const state = new ProtectedStateDirectory(root); await state.initialize();
    const directory = await state.directory('identity');
    await promisify(execFile)('mkfifo', ['-m', '600', join(directory, 'key.json')]);
    await assert.rejects(state.read('identity', 'key.json'), /regular file/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
