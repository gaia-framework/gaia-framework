import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, writeFile, lstat, chmod, symlink, link, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MachineInitialArmRecoveryFiles, completeMachineForwardRecoveryFile } from './MachineInitialArmRecoveryFiles.js';
import { parseInitialArmRecoveryLocal } from './MachineInitialArmRecoveryRecords.js';

const native = process.platform === 'linux' && process.getuid?.() === 0;
test('forward recovery completes an interrupted prefix on the same original file and refuses another body', { skip: !native }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-arm-forward-'));
  try {
    const path = join(directory, 'record.json'), expected = '{"version":1,"state":"closed"}\n';
    await writeFile(path, expected.slice(0, 13), { mode: 0o600 }); const before = await lstat(path);
    await completeMachineForwardRecoveryFile(path, expected);
    const after = await lstat(path); assert.equal(after.ino, before.ino); assert.equal(after.dev, before.dev);
    assert.equal(await readFile(path, 'utf8'), expected);
    await completeMachineForwardRecoveryFile(path, expected);
    await assert.rejects(completeMachineForwardRecoveryFile(path, '{"version":2}\n'));
    assert.equal(await readFile(path, 'utf8'), expected);
  } finally { await rm(directory, { recursive: true }); }
});

test('forward publication refuses aliases, multiple links and unsafe modes without changing their bytes', { skip: !native }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-arm-refuse-'));
  try {
    const target = join(directory, 'target'), alias = join(directory, 'alias'), hard = join(directory, 'hard');
    await writeFile(target, 'original', { mode: 0o600 }); await symlink(target, alias);
    await assert.rejects(completeMachineForwardRecoveryFile(alias, 'original-plus'));
    await link(target, hard); await assert.rejects(completeMachineForwardRecoveryFile(hard, 'original-plus'));
    await rm(hard); await chmod(target, 0o640);
    await assert.rejects(completeMachineForwardRecoveryFile(target, 'original-plus'));
    assert.equal(await readFile(target, 'utf8'), 'original');
  } finally { await rm(directory, { recursive: true }); }
});

test('interrupted config replacement advances only original or exact target and guard retirement preserves its original object', { skip: !native }, async () => {
  // The production guard requires every ancestor to be root-owned and non-writable by other users.
  const directory = await mkdtemp('/root/gaia-arm-replace-');
  try {
    await chmod(directory, 0o700);
    const files = new MachineInitialArmRecoveryFiles(), id = '00000000-0000-4000-8000-000000000001';
    const path = join(directory, 'config.json'), next = '{"new":true}\n', old = '{"old":true}\n';
    await writeFile(path, old, { mode: 0o600 });
    await writeFile(join(directory, '.initial-arm-' + id + '-config.json'), next.slice(0, 4), { mode: 0o600 });
    await files.replace(path, old, next, id); assert.equal(await readFile(path, 'utf8'), next);
    await files.replace(path, old, next, id);
    await assert.rejects(files.replace(path, old, '{"different":true}\n', id));
    const guard = join(directory, 'maintenance-pending.json'), retained = join(directory, 'retained-intent.json');
    await files.write(guard, old); const before = await lstat(guard);
    await files.retireGuard(guard, retained, old); await files.retireGuard(guard, retained, old);
    assert.equal((await lstat(retained)).ino, before.ino); assert.equal(await files.read(guard), undefined);
    assert.equal(await readFile(retained, 'utf8'), old);
  } finally { await rm(directory, { recursive: true }); }
});

test('a local completion is a closed binding and rejects unknown fields or malformed hashes', () => {
  const record = { version: 1, profile: 'gaia-initial-arm-recovery-local-v1', recoveryId: '00000000-0000-4000-8000-000000000001',
    dispositionSha256: 'a'.repeat(64), selectionSha256: 'b'.repeat(64), serviceSha256: 'c'.repeat(64), nativePreparationSha256: 'd'.repeat(64) };
  assert.deepEqual(parseInitialArmRecoveryLocal(JSON.stringify(record)), record);
  assert.throws(() => parseInitialArmRecoveryLocal(JSON.stringify({ ...record, active: true })));
  assert.throws(() => parseInitialArmRecoveryLocal(JSON.stringify({ ...record, dispositionSha256: 'wrong' })));
});
