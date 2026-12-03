import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { ExclusiveAgentProcessLock } from '../../process/ExclusiveAgentProcessLock.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { RELEASE_ENTRYPOINT } from '../manifest/MachineAgentReleaseManifest.js';
import { digest } from '../manifest/MachineReleaseInventory.js';
import { selectInstalledMachineRelease } from './selectInstalledMachineRelease.js';
import { MachineReleaseSelectionStore } from './MachineReleaseSelectionStore.js';
import { nativeReleaseAcceptance as native, releaseConfigDirectory, releaseFixture as fixture,
  releaseSelectionPath, startRelease, startReleaseCommand } from '../testing/InstalledReleaseFixture.js';

const history = join(releaseConfigDirectory, 'release-history');
const previous = () => readFile(releaseSelectionPath, 'utf8');

test('stopped forward selection retains one operation across prepared-prefix interruption and lost committed receipt', { skip: !native }, () => fixture(async ({ next }) => {
  const original = await previous(), operationId = randomUUID(), store = new MachineReleaseSelectionStore();
  const selected = { version: 2, operationId, releaseId: next.selection.releaseId, manifestSha256: next.selection.manifestSha256 };
  const contents = JSON.stringify(selected) + '\n';
  const receipt = { status: 'committed', operationId, previousSelectionSha256: digest(original), selectionSha256: digest(contents), selected };
  const prepared = JSON.stringify({ version: 1, ...receipt, status: 'prepared', previous: original, contents }) + '\n';
  await mkdir(history, { recursive: true, mode: 0o700 });
  await writeFile(join(history, operationId + '.prepared.json'), prepared.slice(0, 39), { mode: 0o600 });
  await writeFile(join(releaseConfigDirectory, '.release-selection-' + operationId + '.tmp'), contents, { mode: 0o600 });
  // Same actual rename boundary as the product, before its committed receipt exists.
  await rename(join(releaseConfigDirectory, '.release-selection-' + operationId + '.tmp'), releaseSelectionPath);
  assert.deepEqual(await store.commitForward(next.selection, original, operationId), receipt);
  assert.deepEqual(await store.commitForward(next.selection, original, operationId), receipt);
  assert.equal(await readFile(join(history, operationId + '.prepared.json'), 'utf8'), prepared);
  assert.equal(await previous(), contents);
  await assert.rejects(store.commitForward(next.selection, original, randomUUID()));
  assert.equal(await previous(), contents);
}));

test('operator selection CAS retains original bytes and fsynced private preparation/commit receipts', { skip: !native }, () => fixture(async ({ next }) => {
  const original = await previous(), receipt = await selectInstalledMachineRelease(next.selection, digest(original));
  assert.equal(receipt.status, 'committed'); assert.equal(receipt.previousSelectionSha256, digest(original));
  assert.equal(digest(await previous()), receipt.selectionSha256);
  const prepared = JSON.parse(await readFile(join(history, receipt.operationId + '.prepared.json'), 'utf8'));
  const committed = JSON.parse(await readFile(join(history, receipt.operationId + '.committed.json'), 'utf8'));
  assert.equal(prepared.previous, original); assert.equal(prepared.contents, await previous()); assert.equal(prepared.status, 'prepared');
  assert.deepEqual(committed, { version: 1, ...receipt });
  assert.equal((await lstat(releaseSelectionPath)).mode & 0o7777, 0o600);
  assert.equal((await lstat(join(history, receipt.operationId + '.prepared.json'))).mode & 0o7777, 0o600);
  assert.equal((await lstat(join(history, receipt.operationId + '.committed.json'))).mode & 0o7777, 0o600);
  await assert.rejects(selectInstalledMachineRelease(next.selection, digest(original)));
  assert.equal(digest(await previous()), receipt.selectionSha256);
}));

test('first installation requires explicit absence; selecting a previous payload requires the NEW current digest', { skip: !native }, () => fixture(async ({ selection, next }) => {
  const original = await previous(); await rm(releaseSelectionPath);
  await assert.rejects(selectInstalledMachineRelease(next.selection, digest(original)));
  const installed = await selectInstalledMachineRelease(next.selection, null);
  assert.equal(installed.previousSelectionSha256, null);
  await assert.rejects(selectInstalledMachineRelease(selection, null));
  const reverted = await selectInstalledMachineRelease(selection, installed.selectionSha256);
  assert.equal(reverted.previousSelectionSha256, installed.selectionSha256);
  assert.deepEqual(JSON.parse(await previous()), reverted.selected);
  assert.equal(reverted.selected.releaseId, selection.releaseId);
  assert.equal(reverted.selected.version, 2);
  assert.equal(reverted.selected.operationId, reverted.operationId);
}));

test('two competing operator selections cannot both commit against one original digest', { skip: !native }, () => fixture(async ({ alternate, next }) => {
  const checksum = digest(await previous());
  const results = await Promise.allSettled([selectInstalledMachineRelease(next.selection, checksum), selectInstalledMachineRelease(alternate.selection, checksum)]);
  const committed = results.filter(result => result.status === 'fulfilled');
  assert.equal(committed.length, 1); assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  assert.equal(digest(await previous()), committed[0].value.selectionSha256);
}));

test('an already selected target cannot create another commitment while retaining the same compare digest', { skip: !native }, () => fixture(async ({ next }) => {
  const first = await selectInstalledMachineRelease(next.selection, digest(await previous())), before = await historyFiles();
  await assert.rejects(selectInstalledMachineRelease(next.selection, first.selectionSha256));
  assert.equal(digest(await previous()), first.selectionSha256); assert.deepEqual(await historyFiles(), before);
}));

test('returning to the same payload cannot resurrect a stale selection digest from an earlier installation', { skip: !native }, () => fixture(async ({ selection, next, alternate }) => {
  const forward = await selectInstalledMachineRelease(next.selection, digest(await previous()));
  const firstReturn = await selectInstalledMachineRelease(selection, forward.selectionSha256);
  const other = await selectInstalledMachineRelease(alternate.selection, firstReturn.selectionSha256);
  const secondReturn = await selectInstalledMachineRelease(selection, other.selectionSha256);
  await assert.rejects(selectInstalledMachineRelease(next.selection, firstReturn.selectionSha256));
  assert.notEqual(secondReturn.selectionSha256, firstReturn.selectionSha256);
  assert.equal(digest(await previous()), secondReturn.selectionSha256);
}));

test('a normal native or Compose agent host lock refuses selection without changing original bytes', { skip: !native }, () => fixture(async ({ next }) => {
  const original = await previous(), lock = await ExclusiveAgentProcessLock.acquire(new ProtectedStateDirectory('/run/gaia-workspace-machine-agent'));
  try { await assert.rejects(selectInstalledMachineRelease(next.selection, digest(original))); }
  finally { await lock.release(); }
  assert.equal(await previous(), original);
}));

test('a verified launcher holds selection authority through verification, execution and graceful drain', { skip: !native }, () => fixture(async ({ next }) => {
  const original = await previous(), running = startRelease([]);
  try {
    await running.waitForFrame('candidate-ready');
    await assert.rejects(selectInstalledMachineRelease(next.selection, digest(original)));
    assert.equal(await previous(), original);
  } finally { running.child.kill('SIGTERM'); assert.equal((await running.exited).code, 0); }
  const successor = await selectInstalledMachineRelease(next.selection, digest(original));
  assert.equal(digest(await previous()), successor.selectionSha256);
}));

test('tampered target payload refuses before creating an accepted selection receipt', { skip: !native }, () => fixture(async ({ next }) => {
  const original = await previous(), before = await historyFiles();
  await writeFile(join(next.root, RELEASE_ENTRYPOINT), 'throw Error("invalid candidate");\n');
  await assert.rejects(selectInstalledMachineRelease(next.selection, digest(original)));
  assert.equal(await previous(), original); assert.deepEqual(await historyFiles(), before);
}));

test('public selection history refuses before mutation and retains the original pointer', { skip: !native }, () => fixture(async ({ next }) => {
  const original = await previous(); await mkdir(history, { mode: 0o700, recursive: true }); await chmod(history, 0o755);
  try { await assert.rejects(selectInstalledMachineRelease(next.selection, digest(original))); }
  finally { await chmod(history, 0o700); }
  assert.equal(await previous(), original);
}));

test('an aliased history directory cannot redirect original selection bytes', { skip: !native }, () => fixture(async ({ next }) => {
  const original = await previous(), retained = history + '-retained-' + randomUUID();
  await mkdir(history, { mode: 0o700, recursive: true });
  await rename(history, retained); await symlink(retained, history);
  try { await assert.rejects(selectInstalledMachineRelease(next.selection, digest(original))); }
  finally { await rm(history); await rename(retained, history); }
  assert.equal(await previous(), original);
}));

test('operator CLI refuses malformed arguments with fixed redacted output and no selection change', { skip: !native }, () => fixture(async () => {
  const original = await previous(), result = await startReleaseCommand('select-release.js', ['PRIVATE_ARGUMENT_SENTINEL']).exited;
  assert.equal(result.code, 78); assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), '{"kind":"machine-release-selection-failed"}');
  assert.equal(await previous(), original);
}));

test('acceptance refuses an existing normal operator configuration before touching selection', { skip: !native }, () => fixture(async () => {
  const original = await previous(), config = join(releaseConfigDirectory, 'config.json');
  await writeFile(config, '{"normalOperatorSentinel":true}', { mode: 0o600 });
  let entered = false;
  try { await assert.rejects(fixture(async () => { entered = true; }), /requires an empty operator configuration/); }
  finally { await rm(config); }
  assert.equal(entered, false); assert.equal(await previous(), original);
}));

async function historyFiles(): Promise<string[]> {
  try { return (await readdir(history)).sort(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
