import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { chmod, lstat, mkdir, open, readFile, readdir, readlink, rename, rm, symlink, writeFile, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { ExclusiveAgentProcessLock } from '../../process/ExclusiveAgentProcessLock.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { RELEASE_ENTRYPOINT } from '../manifest/MachineAgentReleaseManifest.js';
import { installMachineAgentRelease } from './MachineReleaseInstallation.js';
import { incomingReleasePath } from './MachineReleaseStaging.js';
import { verifyInstalledMachineAgentRelease, verifyMachineAgentRelease } from '../verifyMachineAgentRelease.js';
import { nativeReleaseAcceptance as native, releaseFixture as fixture, releaseSelectionPath,
  startRelease, startReleaseCommand } from '../testing/InstalledReleaseFixture.js';

const history = '/opt/gaia/workspace-machine-agent/installation-history';

test('promotion retains private durable receipts and installs exact verified payload without selecting or executing it', { skip: !native }, () => fixture(async ({ next }) => {
  const original = await readFile(releaseSelectionPath), bytes = await readFile(join(next.root, RELEASE_ENTRYPOINT));
  const source = incomingReleasePath(next.selection.releaseId); await rename(next.root, source);
  const receipt = await installMachineAgentRelease(next.selection.releaseId, next.selection.manifestSha256);
  assert.equal(receipt.status, 'installed'); await assert.rejects(lstat(source), { code: 'ENOENT' });
  assert.deepEqual(await readFile(join(next.root, RELEASE_ENTRYPOINT)), bytes);
  assert.deepEqual(await readFile(releaseSelectionPath), original);
  await verifyInstalledMachineAgentRelease(next.selection.releaseId, next.selection.manifestSha256);
  const prepared = join(history, receipt.operationId + '.prepared.json'), installed = join(history, receipt.operationId + '.installed.json');
  assert.deepEqual(JSON.parse(await readFile(prepared, 'utf8')), { ...receipt, status: 'prepared' });
  assert.deepEqual(JSON.parse(await readFile(installed, 'utf8')), receipt);
  assert.equal((await lstat(prepared)).mode & 0o7777, 0o600); assert.equal((await lstat(installed)).mode & 0o7777, 0o600);
  assert.equal((await lstat(history)).mode & 0o7777, 0o700);
}));

test('a failed payload flush waits for the other file to close and retains only the prepared receipt', { skip: !native }, context => fixture(async ({ next }) => {
  const { releaseId, manifestSha256 } = next.selection;
  const source = incomingReleasePath(releaseId), before = await historyFiles();
  await rename(next.root, source);
  const entrypoint = join(source, RELEASE_ENTRYPOINT), sibling = join(source, 'apps/workspace-machine-agent/package.json');
  const probe = await open(entrypoint, 'r');
  const prototype = Object.getPrototypeOf(probe) as FileHandle;
  await probe.close();

  const events = new EventEmitter();
  const siblingClosing = once(events, 'sibling-closing'), allowSiblingClose = once(events, 'allow-close');
  let siblingDidClose = false, faultInjected = false, timedOut = false;
  const releasedAfterClose: boolean[] = [];
  const sync = prototype.sync, release = ExclusiveAgentProcessLock.prototype.release;
  let timer: NodeJS.Timeout | undefined;
  context.mock.method(prototype, 'sync', async function(this: FileHandle) {
    const path = await readlink('/proc/self/fd/' + this.fd);
    if (path !== entrypoint && path !== sibling) return sync.call(this);
    timer ??= setTimeout(() => {
      timedOut = true;
      events.emit('sibling-closing');
      events.emit('allow-close');
    }, 5_000);
    const close = this.close.bind(this);
    if (path === entrypoint) {
      this.close = async () => {
        await close();
        // Let the rejection reach the promotion lock before the sibling can close.
        setImmediate(() => events.emit('allow-close'));
      };
      await siblingClosing;
      faultInjected = true;
      throw new Error('Injected release payload flush failure');
    }
    await sync.call(this);
    this.close = async () => {
      events.emit('sibling-closing');
      await allowSiblingClose;
      await close();
      siblingDidClose = true;
    };
  });
  context.mock.method(ExclusiveAgentProcessLock.prototype, 'release', function(this: ExclusiveAgentProcessLock) {
    if (faultInjected) releasedAfterClose.push(siblingDidClose);
    return release.call(this);
  });
  try {
    await assert.rejects(installMachineAgentRelease(releaseId, manifestSha256));
    assert.equal(timedOut, false, 'Both files must be in flight together');
    assert.equal(faultInjected, true);
    assert.equal(siblingDidClose, true);
    assert.ok(releasedAfterClose.length > 0 && releasedAfterClose.every(Boolean), 'Promotion unlocked before the sibling closed');
    await assert.rejects(lstat(next.root), { code: 'ENOENT' });
    await verifyMachineAgentRelease(releaseId, manifestSha256);
    const added = (await historyFiles()).filter(name => !before.includes(name));
    assert.equal(added.length, 1);
    const receipt = JSON.parse(await readFile(join(history, added[0]), 'utf8'));
    assert.equal(added[0], receipt.operationId + '.prepared.json');
    assert.deepEqual(receipt, { version: 1, status: 'prepared', operationId: receipt.operationId, releaseId, manifestSha256 });
    await rename(source, next.root);
  } finally {
    clearTimeout(timer);
    events.emit('allow-close');
  }
}));

test('trusted digest mismatch refuses before promotion and preparation', { skip: !native }, () => fixture(async ({ next }) => {
  const before = await historyFiles(), source = incomingReleasePath(next.selection.releaseId); await rename(next.root, source);
  await assert.rejects(installMachineAgentRelease(next.selection.releaseId, '0'.repeat(64)));
  assert.equal((await lstat(source)).isDirectory(), true); await assert.rejects(lstat(next.root), { code: 'ENOENT' });
  assert.deepEqual(await historyFiles(), before); await rename(source, next.root);
}));

test('an existing empty installation is never replaced', { skip: !native }, () => fixture(async ({ next }) => {
  const source = incomingReleasePath(next.selection.releaseId); await rename(next.root, source); await mkdir(next.root, { mode: 0o700 });
  const inode = (await lstat(next.root)).ino;
  await assert.rejects(installMachineAgentRelease(next.selection.releaseId, next.selection.manifestSha256));
  assert.equal((await lstat(next.root)).ino, inode); assert.deepEqual(await readdir(next.root), []);
  await rm(next.root, { recursive: true }); await rename(source, next.root);
}));

test('a destination alias is never followed or overwritten', { skip: !native }, () => fixture(async ({ root, next }) => {
  const source = incomingReleasePath(next.selection.releaseId); await rename(next.root, source); await symlink(root, next.root);
  await assert.rejects(installMachineAgentRelease(next.selection.releaseId, next.selection.manifestSha256));
  assert.equal((await lstat(next.root)).isSymbolicLink(), true);
  await rm(next.root); await rename(source, next.root);
}));

test('competing promotions of the same identity have exactly one winner and cannot overwrite it', { skip: !native }, () => fixture(async ({ next }) => {
  await rename(next.root, incomingReleasePath(next.selection.releaseId));
  const results = await Promise.allSettled([installMachineAgentRelease(next.selection.releaseId, next.selection.manifestSha256),
    installMachineAgentRelease(next.selection.releaseId, next.selection.manifestSha256)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  await verifyInstalledMachineAgentRelease(next.selection.releaseId, next.selection.manifestSha256);
}));

test('an active normal agent lock refuses promotion without preparation', { skip: !native }, () => fixture(async ({ next }) => {
  const source = incomingReleasePath(next.selection.releaseId); await rename(next.root, source); const before = await historyFiles();
  const lock = await ExclusiveAgentProcessLock.acquire(new ProtectedStateDirectory('/run/gaia-workspace-machine-agent'));
  try { await assert.rejects(installMachineAgentRelease(next.selection.releaseId, next.selection.manifestSha256)); }
  finally { await lock.release(); }
  assert.deepEqual(await historyFiles(), before); await rename(source, next.root);
}));

test('a verified launcher keeps promotion excluded until graceful drain', { skip: !native }, () => fixture(async ({ next }) => {
  const source = incomingReleasePath(next.selection.releaseId); await rename(next.root, source); const running = startRelease([]);
  try {
    await running.waitForFrame('candidate-ready');
    await assert.rejects(installMachineAgentRelease(next.selection.releaseId, next.selection.manifestSha256));
    await assert.rejects(lstat(next.root), { code: 'ENOENT' });
  } finally { running.child.kill('SIGTERM'); assert.equal((await running.exited).code, 0); }
  await installMachineAgentRelease(next.selection.releaseId, next.selection.manifestSha256);
}));

test('unsafe installation history refuses before moving a verified source', { skip: !native }, () => fixture(async ({ next }) => {
  const source = incomingReleasePath(next.selection.releaseId); await rename(next.root, source);
  await mkdir(history, { mode: 0o700 }).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; });
  await chmod(history, 0o750);
  try { await assert.rejects(installMachineAgentRelease(next.selection.releaseId, next.selection.manifestSha256)); }
  finally { await chmod(history, 0o700); }
  await assert.rejects(lstat(next.root), { code: 'ENOENT' }); await rename(source, next.root);
}));

test('packaged install command refuses extra arguments without printing supplied private text', { skip: !native }, () => fixture(async ({ next }) => {
  const source = incomingReleasePath(next.selection.releaseId); await rename(next.root, source);
  const refused = await startReleaseCommand('install-release.js', [next.selection.releaseId, next.selection.manifestSha256, 'PRIVATE_SENTINEL']).exited;
  assert.equal(refused.code, 78); assert.equal(refused.stdout, '');
  assert.equal(refused.stderr, '{"kind":"machine-release-installation-failed"}\n');
  const installed = await startReleaseCommand('install-release.js', [next.selection.releaseId, next.selection.manifestSha256]).exited;
  assert.equal(installed.code, 0); assert.equal(JSON.parse(installed.stdout).kind, 'machine-release-installed');
  assert.equal(installed.stderr, '');
}));

test('tampered staging bytes cannot be promoted against the previously trusted digest', { skip: !native }, () => fixture(async ({ next }) => {
  const bytes = await readFile(join(next.root, RELEASE_ENTRYPOINT));
  await writeFile(join(next.root, RELEASE_ENTRYPOINT), 'throw Error("untrusted code");');
  const source = incomingReleasePath(next.selection.releaseId); await rename(next.root, source); const before = await historyFiles();
  await assert.rejects(installMachineAgentRelease(next.selection.releaseId, next.selection.manifestSha256));
  assert.deepEqual(await historyFiles(), before); await rename(source, next.root);
  await writeFile(join(next.root, RELEASE_ENTRYPOINT), bytes);
}));

async function historyFiles(): Promise<string[]> {
  try { return (await readdir(history)).sort(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
