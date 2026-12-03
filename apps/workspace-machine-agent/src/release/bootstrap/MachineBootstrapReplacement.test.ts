import assert from 'node:assert/strict';
import { chmod, lstat, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { ExclusiveAgentProcessLock } from '../../process/ExclusiveAgentProcessLock.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { RELEASE_ENTRYPOINT } from '../manifest/MachineAgentReleaseManifest.js';
import { installMachineAgentBootstrap } from './MachineBootstrapInstallation.js';
import { replaceMachineAgentBootstrap as replace, RETAINED_BOOTSTRAPS } from './MachineBootstrapReplacement.js';
import { BOOTSTRAP_HISTORY, BOOTSTRAP_PENDING, BOOTSTRAP_STATE, parseMachineBootstrapState } from '../MachineBootstrapState.js';
import { digest } from '../manifest/MachineReleaseInventory.js';
import { MACHINE_RELEASE_BOOTSTRAP as launcher } from '../installation/MachineReleaseStaging.js';
import { selectInstalledMachineRelease } from '../installation/selectInstalledMachineRelease.js';
import { nativeReleaseAcceptance as native, releaseFixture, releaseSelectionPath, startRelease, startReleaseCommand } from '../testing/InstalledReleaseFixture.js';
import { verifyInstalledMachineAgentBootstrap } from '../verifyMachineAgentRelease.js';

function fixture(run: Parameters<typeof releaseFixture>[0]): Promise<void> {
  return releaseFixture(async value => {
    let passed = false;
    try { await installMachineAgentBootstrap(value.selection.releaseId, value.selection.manifestSha256); await run(value); passed = true; }
    finally { if (passed) { await rm(launcher, { recursive: true }); await rm(BOOTSTRAP_STATE); } }
  }, true);
}

async function authority(): Promise<string> { return digest(await readFile(BOOTSTRAP_STATE)); }

test('replacement retains original tree and authority bytes, private receipts and unchanged selected payload', { skip: !native }, () => fixture(async ({ next }) => {
  const oldPointer = await readFile(BOOTSTRAP_STATE), selection = await readFile(releaseSelectionPath);
  const oldFile = join(launcher, RELEASE_ENTRYPOINT), oldInfo = await lstat(oldFile), oldBytes = await readFile(oldFile);
  const receipt = await replace(next.selection.releaseId, next.selection.manifestSha256, digest(oldPointer));
  await verifyInstalledMachineAgentBootstrap(next.selection.manifestSha256);
  const retained = join(RETAINED_BOOTSTRAPS, receipt.operationId, RELEASE_ENTRYPOINT);
  assert.equal((await lstat(retained)).ino, oldInfo.ino); assert.deepEqual(await readFile(retained), oldBytes);
  assert.deepEqual(await readFile(join(BOOTSTRAP_HISTORY, receipt.operationId + '.previous.json')), oldPointer);
  const state = parseMachineBootstrapState((await readFile(BOOTSTRAP_STATE)).toString()); assert.equal(state.operationId, receipt.operationId);
  for (const status of ['prepared', 'installed', 'intent']) {
    const path = join(BOOTSTRAP_HISTORY, receipt.operationId + '.' + status + '.json');
    assert.equal((await lstat(path)).mode & 0o7777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { ...receipt, status: status === 'installed' ? 'installed' : 'prepared' });
  }
  assert.deepEqual(await readFile(releaseSelectionPath), selection); await assert.rejects(lstat(BOOTSTRAP_PENDING), { code: 'ENOENT' });
}));

test('bootstrap nonce changes when returning to an earlier bundle, refusing stale ABA authority', { skip: !native }, () => fixture(async ({ selection, next }) => {
  const stale = await authority();
  await replace(next.selection.releaseId, next.selection.manifestSha256, stale);
  await replace(selection.releaseId, selection.manifestSha256, await authority());
  assert.notEqual(await authority(), stale);
  await assert.rejects(replace(next.selection.releaseId, next.selection.manifestSha256, stale));
  await verifyInstalledMachineAgentBootstrap(selection.manifestSha256);
}));

test('competing bootstrap CAS replacements have one winner and one retained previous tree', { skip: !native }, () => fixture(async ({ next, alternate }) => {
  const before = await authority(), history = await readdir(BOOTSTRAP_HISTORY);
  const results = await Promise.allSettled([replace(next.selection.releaseId, next.selection.manifestSha256, before),
    replace(alternate.selection.releaseId, alternate.selection.manifestSha256, before)]);
  assert.equal(results.filter(row => row.status === 'fulfilled').length, 1); assert.equal(results.filter(row => row.status === 'rejected').length, 1);
  assert.equal((await readdir(BOOTSTRAP_HISTORY)).length - history.length, 4);
}));

test('same bootstrap bundle refuses a no-op commitment', { skip: !native }, () => fixture(async ({ selection }) => {
  const before = await authority(), history = await readdir(BOOTSTRAP_HISTORY);
  await assert.rejects(replace(selection.releaseId, selection.manifestSha256, before));
  assert.equal(await authority(), before); assert.deepEqual(await readdir(BOOTSTRAP_HISTORY), history);
}));

test('wrong current or target digest refuses before preparation and preserves the original launcher', { skip: !native }, () => fixture(async ({ selection, next }) => {
  const before = await authority(), history = await readdir(BOOTSTRAP_HISTORY);
  await assert.rejects(replace(next.selection.releaseId, next.selection.manifestSha256, '0'.repeat(64)));
  await assert.rejects(replace(next.selection.releaseId, '0'.repeat(64), before));
  assert.equal(await authority(), before); assert.deepEqual(await readdir(BOOTSTRAP_HISTORY), history);
  await verifyInstalledMachineAgentBootstrap(selection.manifestSha256);
}));

test('missing legacy authority is refused rather than inferred from matching launcher bytes', { skip: !native }, () => fixture(async ({ next }) => {
  const original = await readFile(BOOTSTRAP_STATE), before = await authority(); await rm(BOOTSTRAP_STATE);
  try { await assert.rejects(replace(next.selection.releaseId, next.selection.manifestSha256, before)); }
  finally { await writeFile(BOOTSTRAP_STATE, original, { mode: 0o600 }); }
}));

test('public authority metadata is refused without changing bootstrap bytes', { skip: !native }, () => fixture(async ({ next }) => {
  const before = await authority(); await chmod(BOOTSTRAP_STATE, 0o644);
  try { await assert.rejects(replace(next.selection.releaseId, next.selection.manifestSha256, before)); }
  finally { await chmod(BOOTSTRAP_STATE, 0o600); }
  assert.equal(await authority(), before);
}));

test('tampered existing bootstrap refuses replacement rather than concealing modified code', { skip: !native }, () => fixture(async ({ next }) => {
  const path = join(launcher, RELEASE_ENTRYPOINT), original = await readFile(path); await writeFile(path, 'throw Error("tampered");');
  try { await assert.rejects(replace(next.selection.releaseId, next.selection.manifestSha256, await authority())); }
  finally { await writeFile(path, original); }
}));

test('normal native or Compose host ownership excludes bootstrap replacement', { skip: !native }, () => fixture(async ({ next }) => {
  const before = await authority(), lock = await ExclusiveAgentProcessLock.acquire(new ProtectedStateDirectory('/run/gaia-workspace-machine-agent'));
  try { await assert.rejects(replace(next.selection.releaseId, next.selection.manifestSha256, before)); }
  finally { await lock.release(); }
  assert.equal(await authority(), before);
}));

test('actual verified execution excludes replacement until the same process drains', { skip: !native }, () => fixture(async ({ next }) => {
  const before = await authority(), running = startRelease([]);
  try { await running.waitForFrame('candidate-ready'); await assert.rejects(replace(next.selection.releaseId, next.selection.manifestSha256, before)); }
  finally { running.child.kill('SIGTERM'); assert.equal((await running.exited).code, 0); }
  await replace(next.selection.releaseId, next.selection.manifestSha256, before);
}));

test('incomplete retained intent blocks replacement, selection and verified execution without replay', { skip: !native }, () => fixture(async ({ next }) => {
  const before = await authority(), intent = Buffer.from('{"private":"interrupted intent fixture"}\n');
  await writeFile(BOOTSTRAP_PENDING, intent, { flag: 'wx', mode: 0o600 });
  try {
    await assert.rejects(replace(next.selection.releaseId, next.selection.manifestSha256, before));
    await assert.rejects(selectInstalledMachineRelease(next.selection, digest(await readFile(releaseSelectionPath))));
    const result = await startRelease().exited; assert.equal(result.code, 78); assert(!result.stdout.includes('candidate-entered'));
    assert.deepEqual(await readFile(BOOTSTRAP_PENDING), intent); assert.equal(await authority(), before);
  } finally { await rm(BOOTSTRAP_PENDING); }
}));

test('packaged replacement CLI rejects private extra arguments and commits with exact authority', { skip: !native }, () => fixture(async ({ next }) => {
  const args = [next.selection.releaseId, next.selection.manifestSha256, await authority()];
  const bad = await startReleaseCommand('replace-bootstrap.js', [...args, 'PRIVATE_SENTINEL']).exited;
  assert.equal(bad.code, 78); assert.equal(bad.stdout, ''); assert.equal(bad.stderr, '{"kind":"machine-bootstrap-replacement-failed"}\n');
  const good = await startReleaseCommand('replace-bootstrap.js', args).exited;
  assert.equal(good.code, 0); assert.equal(JSON.parse(good.stdout).kind, 'machine-bootstrap-replaced'); assert.equal(good.stderr, '');
}));
