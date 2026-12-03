import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { parseInstalledMachineRelease } from './InstalledMachineRelease.js';
import { releaseFixture as fixture, startRelease as start, releaseSelectionPath as selectionPath, releaseConfigDirectory as config, candidateSource as source, nativeReleaseAcceptance as native } from './testing/InstalledReleaseFixture.js';
import { RELEASE_ENTRYPOINT } from './manifest/MachineAgentReleaseManifest.js';
import { verifyInstalledMachineAgentRelease } from './verifyMachineAgentRelease.js';

test('installed release selection permits only a versioned UUID/digest, never an alternate path or flags', () => {
  const good = { version: 1, releaseId: randomUUID(), manifestSha256: 'a'.repeat(64) };
  assert.deepEqual(parseInstalledMachineRelease(JSON.stringify(good)), good);
  const managed = { ...good, version: 2, operationId: randomUUID() };
  assert.deepEqual(parseInstalledMachineRelease(JSON.stringify(managed)), managed);
  for (const value of [null, [], {}, { ...good, version: 2 }, { ...managed, operationId: '../alias' }, { ...managed, extra: true }, { ...good, releaseId: '../current' },
    { ...good, manifestSha256: 'sha256:' + good.manifestSha256 }, { ...good, path: '/tmp/candidate' },
    { ...good, arguments: ['--eval', 'untrusted'] }]) assert.throws(() => parseInstalledMachineRelease(JSON.stringify(value)));
});

test('installed verification reads its fixed releases tree without requiring candidate staging', { skip: !native }, () => fixture(async ({ selection }) => {
  const manifest = await verifyInstalledMachineAgentRelease(selection.releaseId, selection.manifestSha256);
  assert.equal(manifest.entrypoint, RELEASE_ENTRYPOINT);
}));

test('actual stable launcher verifies then runs the selected check in the SAME process', { skip: !native }, () => fixture(async () => {
  const running = start(), result = await running.exited;
  assert.equal(result.code, 0, result.stderr);
  const frames = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(frames[0].kind, 'machine-release-launch-verified');
  assert.deepEqual(frames[1], { kind: 'candidate-entered', pid: running.child.pid, args: ['--check'] });
}));

test('changed installed bytes, wrong digest and extra arguments refuse BEFORE candidate execution', { skip: !native }, () => fixture(async ({ root, selection }) => {
  await writeFile(selectionPath, JSON.stringify({ ...selection, manifestSha256: '0'.repeat(64) }));
  await refused(start());
  await writeFile(selectionPath, JSON.stringify(selection));
  await refused(start(['--eval', 'PRIVATE_ARGUMENT_SENTINEL']));
  await writeFile(join(root, RELEASE_ENTRYPOINT), source + '\n// altered\n');
  await refused(start());
}));

test('a public or aliased selection refuses before execution without changing its original contents', { skip: !native }, () => fixture(async ({ selection }) => {
  await chmod(selectionPath, 0o644);
  try { await refused(start()); } finally { await chmod(selectionPath, 0o600); }
  const original = join(config, 'original-selection.json');
  await rename(selectionPath, original); await symlink('original-selection.json', selectionPath);
  try { await refused(start()); }
  finally { await rm(selectionPath); await rename(original, selectionPath); }
  assert.deepEqual(parseInstalledMachineRelease(await readFile(selectionPath, 'utf8')), selection);
}));

test('normal rotation and graceful termination reach the original selected process without a wrapper child', { skip: !native }, () => fixture(async () => {
  const running = start([]), frames: Array<{ kind: string; pid: number }> = [];
  createInterface({ input: running.child.stdout }).on('line', line => {
    const frame = JSON.parse(line); frames.push(frame);
    if (frame.kind === 'candidate-ready') running.child.kill('SIGUSR1');
    if (frame.kind === 'candidate-rotated') running.child.kill('SIGTERM');
  });
  const result = await running.exited;
  assert.equal(result.code, 0, result.stderr);
  const events = frames.filter(row => row.kind.startsWith('candidate-'));
  assert.deepEqual(events.map(row => row.kind), ['candidate-entered', 'candidate-ready', 'candidate-rotated', 'candidate-drained']);
  assert(events.every(row => row.pid === running.child.pid));
}));

test('a selected release directory alias cannot bypass the canonical installed tree', { skip: !native }, () => fixture(async ({ root }) => {
  const original = root + '-original'; await rename(root, original); await symlink(original, root);
  try { await refused(start()); }
  finally { await rm(root); await rename(original, root); }
}));

async function refused(running: ReturnType<typeof start>): Promise<void> {
  const result = await running.exited;
  assert.equal(result.code, 78);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), '{"kind":"machine-release-launch-failed"}');
}
