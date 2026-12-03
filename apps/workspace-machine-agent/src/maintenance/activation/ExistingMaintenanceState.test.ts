import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, link, lstat, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { MachineIdentity } from '../../identity/MachineIdentity.js';
import { ExistingProtectedState } from '../../state/ExistingProtectedState.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';

const native = process.platform === 'linux' && process.getuid?.() === 0 && process.env.GAIA_RUN_MACHINE_RELEASE_ACCEPTANCE === 'true';
async function fixture(run: (root: string) => Promise<void>): Promise<void> {
  const config = '/etc/gaia/workspace-machine-agent';
  const mounts = new Set((await readFile('/proc/self/mountinfo', 'utf8')).trim().split('\n').map(line => line.split(' ')[4]));
  if (!mounts.has(config)) throw new Error('Existing-state tests require an isolated configuration mount');
  const root = join(config, 'existing-state-test-' + randomUUID()); await mkdir(root, { mode: 0o700 }); let passed = false;
  try { await run(root); passed = true; }
  finally {
    if (passed) await rm(root, { recursive: true });
    else console.error(JSON.stringify({ kind: 'existing-state-test-retained', root }));
  }
}

test('operator identity inspection never initializes or generates a missing identity', { skip: !native }, async () => fixture(async root => {
  const missing = join(root, 'missing');
  await assert.rejects(MachineIdentity.loadExisting(new ProtectedStateDirectory(missing)));
  await assert.rejects(lstat(missing), { code: 'ENOENT' });
  assert.deepEqual(await readdir(root), []);
}));

test('an absent child directory is observed without creation, while a missing state root refuses', { skip: !native }, async () => fixture(async root => {
  const state = new ExistingProtectedState(root);
  assert.deepEqual(await state.names('operations'), []);
  await assert.rejects(lstat(join(root, 'operations')), { code: 'ENOENT' });
  await assert.rejects(new ExistingProtectedState(join(root, 'missing')).names('operations'));
  assert.deepEqual(await readdir(root), []);
}));

test('existing-state reads preserve bytes and reject alias, hardlink and permission weakening', { skip: !native }, async () => fixture(async root => {
  const directory = join(root, 'identity'); await mkdir(directory, { mode: 0o700 });
  const target = join(directory, 'machine.json'), other = join(root, 'other');
  await writeFile(other, 'owned observation marker', { mode: 0o600 });
  const state = new ExistingProtectedState(root);
  for (const alias of [symlink, link]) {
    await alias(other, target); await assert.rejects(state.read('identity', 'machine.json')); await rm(target);
  }
  await writeFile(target, 'owned observation marker', { mode: 0o600 });
  assert.equal(await state.read('identity', 'machine.json'), 'owned observation marker');
  await chmod(target, 0o644); await assert.rejects(state.read('identity', 'machine.json'));
  assert.equal(await readFile(target, 'utf8'), 'owned observation marker');
}));
