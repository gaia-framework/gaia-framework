import assert from 'node:assert/strict';
import { lstat, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { ExclusiveAgentProcessLock } from '../../process/ExclusiveAgentProcessLock.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { RELEASE_ENTRYPOINT } from '../manifest/MachineAgentReleaseManifest.js';
import { installMachineAgentBootstrap } from './MachineBootstrapInstallation.js';
import { BOOTSTRAP_STATE } from '../MachineBootstrapState.js';
import { MACHINE_RELEASE_BOOTSTRAP as launcher } from '../installation/MachineReleaseStaging.js';
import { verifyInstalledMachineAgentBootstrap } from '../verifyMachineAgentRelease.js';
import { nativeReleaseAcceptance as native, releaseFixture, releaseSelectionPath,
  startRelease, startReleaseCommand } from '../testing/InstalledReleaseFixture.js';

const history = '/opt/gaia/workspace-machine-agent/bootstrap-history';
function fixture(run: Parameters<typeof releaseFixture>[0], tools = true): Promise<void> {
  return releaseFixture(async value => {
    let passed = false;
    try { await run(value); passed = true; }
    finally { if (passed) { await rm(launcher, { recursive: true, force: true }); await rm(BOOTSTRAP_STATE, { force: true }); } }
  }, tools);
}

test('initial bootstrap deployment copies verified independent bytes without executing code or changing selection', { skip: !native }, () => fixture(async ({ next }) => {
  const original = await readFile(releaseSelectionPath), source = join(next.root, RELEASE_ENTRYPOINT);
  const receipt = await installMachineAgentBootstrap(next.selection.releaseId, next.selection.manifestSha256);
  assert.equal(receipt.role, 'trusted-bootstrap'); assert.equal(receipt.status, 'installed');
  await verifyInstalledMachineAgentBootstrap(next.selection.manifestSha256);
  assert.deepEqual(await readFile(join(launcher, RELEASE_ENTRYPOINT)), await readFile(source));
  assert.notEqual((await lstat(source)).ino, (await lstat(join(launcher, RELEASE_ENTRYPOINT))).ino);
  assert.equal((await lstat(launcher)).mode & 0o7777, 0o700); assert.deepEqual(await readFile(releaseSelectionPath), original);
  const prepared = join(history, receipt.operationId + '.prepared.json'), installed = join(history, receipt.operationId + '.installed.json');
  assert.deepEqual(JSON.parse(await readFile(prepared, 'utf8')), { ...receipt, status: 'prepared' });
  assert.deepEqual(JSON.parse(await readFile(installed, 'utf8')), receipt);
  assert.equal((await lstat(prepared)).mode & 0o7777, 0o600); assert.equal((await lstat(installed)).mode & 0o7777, 0o600);
}));

test('bootstrap digest mismatch refuses before creating preparation or destination', { skip: !native }, () => fixture(async ({ next }) => {
  const before = await historyFiles();
  await assert.rejects(installMachineAgentBootstrap(next.selection.releaseId, '0'.repeat(64)));
  await assert.rejects(lstat(launcher), { code: 'ENOENT' }); assert.deepEqual(await historyFiles(), before);
}));

test('a normal payload without complete bootstrap tooling cannot become the trusted launcher', { skip: !native }, () => fixture(async ({ next }) => {
  const before = await historyFiles();
  await assert.rejects(installMachineAgentBootstrap(next.selection.releaseId, next.selection.manifestSha256));
  await assert.rejects(lstat(launcher), { code: 'ENOENT' }); assert.deepEqual(await historyFiles(), before);
}, false));

test('an existing empty launcher is never replaced or deleted', { skip: !native }, () => fixture(async ({ next }) => {
  await mkdir(launcher, { mode: 0o700 }); const original = (await lstat(launcher)).ino;
  await assert.rejects(installMachineAgentBootstrap(next.selection.releaseId, next.selection.manifestSha256));
  assert.equal((await lstat(launcher)).ino, original); assert.deepEqual(await readdir(launcher), []);
}));

test('a launcher alias is never followed or overwritten', { skip: !native }, () => fixture(async ({ root, next }) => {
  await symlink(root, launcher);
  await assert.rejects(installMachineAgentBootstrap(next.selection.releaseId, next.selection.manifestSha256));
  assert.equal((await lstat(launcher)).isSymbolicLink(), true);
}));

test('competing initial bootstrap deployments have one winner without modifying their source payload', { skip: !native }, () => fixture(async ({ next }) => {
  const bytes = await readFile(join(next.root, RELEASE_ENTRYPOINT));
  const results = await Promise.allSettled([installMachineAgentBootstrap(next.selection.releaseId, next.selection.manifestSha256),
    installMachineAgentBootstrap(next.selection.releaseId, next.selection.manifestSha256)]);
  assert.equal(results.filter(value => value.status === 'fulfilled').length, 1); assert.equal(results.filter(value => value.status === 'rejected').length, 1);
  await verifyInstalledMachineAgentBootstrap(next.selection.manifestSha256); assert.deepEqual(await readFile(join(next.root, RELEASE_ENTRYPOINT)), bytes);
}));

test('normal native or Compose host lock excludes bootstrap deployment', { skip: !native }, () => fixture(async ({ next }) => {
  const lock = await ExclusiveAgentProcessLock.acquire(new ProtectedStateDirectory('/run/gaia-workspace-machine-agent'));
  try { await assert.rejects(installMachineAgentBootstrap(next.selection.releaseId, next.selection.manifestSha256)); }
  finally { await lock.release(); }
  await assert.rejects(lstat(launcher), { code: 'ENOENT' });
}));

test('verified execution excludes bootstrap deployment until normal drain', { skip: !native }, () => fixture(async ({ next }) => {
  const running = startRelease([]);
  try { await running.waitForFrame('candidate-ready'); await assert.rejects(installMachineAgentBootstrap(next.selection.releaseId, next.selection.manifestSha256)); }
  finally { running.child.kill('SIGTERM'); assert.equal((await running.exited).code, 0); }
  await installMachineAgentBootstrap(next.selection.releaseId, next.selection.manifestSha256);
}));

test('tampered installed source cannot populate the trusted bootstrap', { skip: !native }, () => fixture(async ({ next }) => {
  const source = join(next.root, RELEASE_ENTRYPOINT), bytes = await readFile(source); const before = await historyFiles();
  await writeFile(source, 'throw Error("untrusted candidate");');
  await assert.rejects(installMachineAgentBootstrap(next.selection.releaseId, next.selection.manifestSha256));
  await assert.rejects(lstat(launcher), { code: 'ENOENT' }); assert.deepEqual(await historyFiles(), before);
  await writeFile(source, bytes);
}));

test('packaged bootstrap deployment rejects extra arguments with a fixed redacted failure', { skip: !native }, () => fixture(async ({ next }) => {
  const bad = await startReleaseCommand('install-bootstrap.js', [next.selection.releaseId, next.selection.manifestSha256, 'PRIVATE_SENTINEL']).exited;
  assert.equal(bad.code, 78); assert.equal(bad.stdout, ''); assert.equal(bad.stderr, '{"kind":"machine-bootstrap-installation-failed"}\n');
  const good = await startReleaseCommand('install-bootstrap.js', [next.selection.releaseId, next.selection.manifestSha256]).exited;
  assert.equal(good.code, 0); assert.equal(JSON.parse(good.stdout).kind, 'machine-bootstrap-installed'); assert.equal(good.stderr, '');
}));

async function historyFiles(): Promise<string[]> {
  try { return (await readdir(history)).sort(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
