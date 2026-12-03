import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseMachineAgentConfig } from '../../config/MachineAgentConfig.js';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { machineServiceInstance } from '../systemd/MachineServiceInstance.js';
import { createSuccessorPreparation, type SuccessorPreparationReceipt } from './MachineSuccessorIntent.js';
import { MachineSuccessorPayload, assertSuccessorPayloadHistories, successorCandidatePath,
  successorPayloadHistories, successorPayloadRecords, type SuccessorCodeBindings } from './MachineSuccessorPayload.js';

function fixture() {
  const predecessorId = randomUUID(), previousRelease = randomUUID(), previousOperation = randomUUID();
  const configurationBytes = JSON.stringify({ version: 1, endpoint: 'wss://control.example/machines',
    disk: { mountpoint: '/srv/gaia-data-successor-test', filesystemUuid: randomUUID(), minimumAvailableBytes: 1 },
    images: { architecture: 'linux/amd64', allowed: { supervisor: ['sha256:' + 'a'.repeat(64)], workload: ['sha256:' + 'b'.repeat(64)] } },
    capacity: { cpuMillis: 1000, memoryBytes: 268_435_456 } }, null, 2) + '\n';
  const bootstrap = { version: 1 as const, operationId: previousOperation, sourceReleaseId: previousRelease, manifestSha256: 'c'.repeat(64) };
  const bootstrapBytes = JSON.stringify(bootstrap) + '\n';
  const selected = { version: 2 as const, operationId: previousOperation, releaseId: previousRelease, manifestSha256: 'd'.repeat(64) };
  const selectionBytes = JSON.stringify(selected) + '\n';
  const installation = { version: 1 as const, installationId: predecessorId, publicKey: 'p'.repeat(43),
    assignment: { machineId: randomUUID(), computerId: randomUUID(), userId: 'original-owner', assignmentGeneration: 9 },
    configurationSha256: digest(configurationBytes), bootstrapAuthoritySha256: digest(bootstrapBytes) };
  const codeSha256 = digest(JSON.stringify({ selectionSha256: digest(selectionBytes), bootstrapAuthoritySha256: digest(bootstrapBytes),
    selectedManifestSha256: selected.manifestSha256, bootstrapManifestSha256: bootstrap.manifestSha256 }));
  const original: SuccessorCodeBindings = { configurationBytes, serviceBytes: JSON.stringify(installation) + '\n', selectionBytes, bootstrapBytes,
    config: parseMachineAgentConfig(configurationBytes), installation, selected, bootstrap, input: { device: '11', inode: '23' }, codeSha256 };
  const request = { predecessorId, terminalSha256: 'e'.repeat(64), releaseId: randomUUID(), manifestSha256: 'f'.repeat(64) };
  const snapshot = { predecessorInput: original.input, pendingSha256: '1'.repeat(64), quarantineSha256: '2'.repeat(64),
    terminalSha256: request.terminalSha256, originalSha256: '3'.repeat(64), configurationSha256: digest(configurationBytes),
    retainedAuthoritySha256: '4'.repeat(64), retainedStateSha256: '5'.repeat(64), candidateManifestSha256: request.manifestSha256,
    predecessorCodeSha256: codeSha256, maskSha256: '6'.repeat(64) };
  const issuer = { version: 1 as const, pid: 1234, startTime: '3456', bootId: randomUUID(),
    unit: 'gaia-machine-successor-preparation-' + randomUUID() + '.service', invocationId: 'a'.repeat(32), commandSha256: '7'.repeat(64) };
  const intent = createSuccessorPreparation(request, snapshot, issuer);

  return { request, original, intent };
}

test('successor candidate path derives only from a strict release UUID and accepts no caller path or action', () => {
  const f = fixture();
  assert.equal(successorCandidatePath(f.request), '/var/lib/gaia-machine-successor-candidates/' + f.request.releaseId);
  for (const changed of [{ releaseId: '../escape' }, { releaseId: '/opt/gaia/other' }, { releaseId: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' },
    { root: '/caller/tree' }, { action: 'resume' }]) {
    assert.throws(() => successorCandidatePath({ ...f.request, ...changed }));
  }
});

test('new bootstrap and CAS selection bind the fresh explicit preparation rather than predecessor startup authority', () => {
  const f = fixture(), records = successorPayloadRecords(f.intent, f.original);
  assert.equal(records.bootstrap.operationId, f.intent.operationId);
  assert.notEqual(records.bootstrap.operationId, f.original.bootstrap.operationId);
  assert.equal(records.bootstrap.sourceReleaseId, f.request.releaseId);
  assert.equal(records.bootstrap.manifestSha256, f.request.manifestSha256);
  assert.deepEqual(records.selected, { version: 2, operationId: f.intent.operationId, releaseId: f.request.releaseId, manifestSha256: f.request.manifestSha256 });
  assert.equal(records.bootstrapAuthoritySha256, digest(records.bootstrapBytes));
  assert.equal(records.installation.bootstrapAuthoritySha256, digest(records.bootstrapBytes));
  assert.notEqual(records.installation.bootstrapAuthoritySha256, f.original.installation.bootstrapAuthoritySha256);
});

test('payload metadata retains original identity, owner, assignment and raw configuration binding without copying private state', () => {
  const f = fixture(), before = JSON.stringify(f.original), records = successorPayloadRecords(f.intent, f.original);
  assert.equal(records.installation.installationId, f.intent.successorId);
  assert.deepEqual(records.installation.assignment, f.original.installation.assignment);
  assert.equal(records.installation.publicKey, f.original.installation.publicKey);
  assert.equal(records.installation.configurationSha256, digest(f.original.configurationBytes));
  assert.equal(JSON.stringify(f.original), before, 'Record construction must not change predecessor values');
  const wire = JSON.stringify(records);
  for (const forbidden of ['privateKey', 'pending-machine', 'machine.json', 'enrollmentToken', 'resolved', 'admissionAllowed']) {
    assert.equal(wire.includes(forbidden), false);
  }
});

test('changed predecessor namespace inode, raw configuration or code refuses before any new records can be derived', () => {
  const f = fixture();
  const changes: Partial<SuccessorCodeBindings>[] = [
    { input: { ...f.original.input, inode: '24' } }, { input: { ...f.original.input, device: '12' } },
    { configurationBytes: f.original.configurationBytes + ' ' }, { codeSha256: '8'.repeat(64) },
    { installation: { ...f.original.installation, installationId: randomUUID() } },
  ];
  for (const change of changes) assert.throws(() => successorPayloadRecords(f.intent, { ...f.original, ...change }));
});

test('forged preparation issuer, mismatched candidate hash and extra clearance fields refuse before candidate I/O', async () => {
  const f = fixture(); let calls = 0;
  const payload = new MachineSuccessorPayload(async () => { calls++; throw new Error('Verifier must not run'); });
  for (const changed of [
    { ...f.intent, issuer: { ...f.intent.issuer, unit: 'gaia-machine-maintenance-' + randomUUID() + '.service' } },
    { ...f.intent, snapshot: { ...f.intent.snapshot, candidateManifestSha256: '0'.repeat(64) } },
    { ...f.intent, resolved: true },
  ]) await assert.rejects(payload.provision(changed));
  await assert.rejects(payload.verifyCandidate({ ...f.request, path: '/caller/tree' } as typeof f.request));
  assert.equal(calls, 0);
});

test('malformed prepared receipt identity and digest fields refuse before reading installed trees', async () => {
  const f = fixture(); let calls = 0;
  const payload = new MachineSuccessorPayload(async () => { calls++; throw new Error('Verifier must not run'); });
  const receipt: SuccessorPreparationReceipt = { version: 1, kind: 'machine-successor-prepared', preparationSha256: digest(JSON.stringify(f.intent) + '\n'),
    successorId: f.intent.successorId, successorInput: { device: '11', inode: '24' }, bootstrapAuthoritySha256: '1'.repeat(64),
    serviceSha256: '2'.repeat(64), selectionSha256: '3'.repeat(64) };
  await assert.rejects(payload.verifyPrepared(f.intent, { ...receipt, successorInput: { device: '11', inode: '0' } }));
  await assert.rejects(payload.verifyPrepared(f.intent, { ...receipt, serviceSha256: 'invalid' }));
  await assert.rejects(payload.verifyPrepared(f.intent, { ...receipt, admissionAllowed: true } as typeof receipt));
  assert.equal(calls, 0);
});

test('new recipient history requires both exact bootstrap and CAS-selection phase receipts', () => {
  const f = fixture(), records = successorPayloadRecords(f.intent, f.original);
  const expected = successorPayloadHistories(f.intent, records);
  assertSuccessorPayloadHistories(f.intent, records, expected.bootstrap, expected.selection);
  for (const name of expected.bootstrap.keys()) {
    const missing = new Map(expected.bootstrap); missing.delete(name);
    assert.throws(() => assertSuccessorPayloadHistories(f.intent, records, missing, expected.selection));
  }
  for (const name of expected.selection.keys()) {
    const missing = new Map(expected.selection); missing.delete(name);
    assert.throws(() => assertSuccessorPayloadHistories(f.intent, records, expected.bootstrap, missing));
  }
});

test('unknown fields, changed content, versions and noncanonical bytes in every new receipt refuse', () => {
  const f = fixture(), records = successorPayloadRecords(f.intent, f.original);
  const expected = successorPayloadHistories(f.intent, records);
  for (const role of ['bootstrap', 'selection'] as const) {
    for (const [name, bytes] of expected[role]) {
      const value = JSON.parse(bytes);
      for (const replacement of [JSON.stringify({ ...value, unrecognized: true }) + '\n', JSON.stringify({ ...value, version: 99 }) + '\n',
        JSON.stringify({ ...value, operationId: randomUUID() }) + '\n', bytes + ' ', bytes.slice(0, -1)]) {
        const changed = new Map(expected[role]); changed.set(name, replacement);
        const bootstrap = role === 'bootstrap' ? changed : expected.bootstrap;
        const selection = role === 'selection' ? changed : expected.selection;
        assert.throws(() => assertSuccessorPayloadHistories(f.intent, records, bootstrap, selection));
      }
    }
  }
});

test('extra, foreign-operation and phase-substituted new history never imply a complete preparation', () => {
  const f = fixture(), records = successorPayloadRecords(f.intent, f.original);
  const expected = successorPayloadHistories(f.intent, records);
  for (const role of ['bootstrap', 'selection'] as const) {
    const extra = new Map(expected[role]); extra.set(randomUUID() + '.installed.json', '{}\n');
    assert.throws(() => assertSuccessorPayloadHistories(f.intent, records,
      role === 'bootstrap' ? extra : expected.bootstrap, role === 'selection' ? extra : expected.selection));
    const substituted = new Map(expected[role]);
    const [name, bytes] = [...substituted][0]; substituted.delete(name); substituted.set(randomUUID() + '.prepared.json', bytes);
    assert.throws(() => assertSuccessorPayloadHistories(f.intent, records,
      role === 'bootstrap' ? substituted : expected.bootstrap, role === 'selection' ? substituted : expected.selection));
  }
});

test('an absent durable preparation intent cannot create a successor namespace or unit drop-in', {
  skip: process.platform !== 'linux' || process.getuid?.() !== 0,
}, async () => {
  const f = fixture(), paths = machineServiceInstance(f.intent.successorId);
  const dropIn = join('/etc/systemd/system', 'gaia-workspace-machine-agent-verified@' + f.intent.successorId + '.service.d');
  let verifierCalls = 0;
  const payload = new MachineSuccessorPayload(async () => { verifierCalls++; throw new Error('No candidate authority'); });
  await assert.rejects(lstat(paths.root), { code: 'ENOENT' });
  await assert.rejects(lstat(dropIn), { code: 'ENOENT' });
  await assert.rejects(payload.provision(f.intent));
  assert.equal(verifierCalls, 0);
  await assert.rejects(lstat(paths.root), { code: 'ENOENT' });
  await assert.rejects(lstat(dropIn), { code: 'ENOENT' });
});
