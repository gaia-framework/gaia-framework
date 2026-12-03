import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MachineHostFileLock } from '../../process/MachineHostFileLock.js';
import { MachineOperationGate } from '../../process/MachineOperationGate.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { MachineMaintenancePendingError } from '../activation/MachineMaintenancePendingError.js';
import { MachineSuccessorAdmission, type SuccessorAdmissionPorts } from './MachineSuccessorAdmission.js';
import { createSuccessorHandoff, createSuccessorPreparation, type NativeSuccessorRecipient, type SuccessorPreparationReceipt } from './MachineSuccessorIntent.js';
import type { SuccessorHistoryEntry } from './MachineSuccessorHistory.js';

/** In-memory kernel/catalog/ledger and flock ports exercise the shipped callback gate, not Linux qualification. */
function fixture() {
  const issuer = { version: 1 as const, pid: 1, startTime: '1', bootId: randomUUID(),
    unit: 'gaia-machine-successor-preparation-' + randomUUID() + '.service', invocationId: 'a'.repeat(32), commandSha256: '1'.repeat(64) };
  const preparation = createSuccessorPreparation({ predecessorId: randomUUID(), terminalSha256: '2'.repeat(64), releaseId: randomUUID(), manifestSha256: '3'.repeat(64) },
    { predecessorInput: { device: '8', inode: '1' }, pendingSha256: '4'.repeat(64), quarantineSha256: '5'.repeat(64), terminalSha256: '2'.repeat(64),
      originalSha256: '6'.repeat(64), configurationSha256: '7'.repeat(64), retainedAuthoritySha256: '8'.repeat(64), retainedStateSha256: '9'.repeat(64),
      candidateManifestSha256: '3'.repeat(64), predecessorCodeSha256: 'b'.repeat(64), maskSha256: 'c'.repeat(64) }, issuer);
  const prepared: SuccessorPreparationReceipt = { version: 1, kind: 'machine-successor-prepared', successorId: preparation.successorId,
    preparationSha256: 'd'.repeat(64), successorInput: { device: '8', inode: '2' }, bootstrapAuthoritySha256: 'e'.repeat(64),
    serviceSha256: 'f'.repeat(64), selectionSha256: '0'.repeat(64) };
  const intent = createSuccessorHandoff({ action: 'activate', successorId: preparation.successorId, preparationSha256: prepared.preparationSha256,
    previousCompletionSha256: null }, preparation, prepared, { ...issuer, unit: issuer.unit.replace('preparation', 'handoff') });
  const recipient: NativeSuccessorRecipient = { version: 1, installationId: preparation.successorId, pid: 2, startTime: '2', bootId: issuer.bootId,
    unit: 'gaia-workspace-machine-agent-verified@' + preparation.successorId + '.service', invocationId: 'b'.repeat(32), commandSha256: 'c'.repeat(64),
    input: prepared.successorInput, configurationSha256: preparation.snapshot.configurationSha256, serviceSha256: prepared.serviceSha256,
    selectionSha256: prepared.selectionSha256, bootstrapAuthoritySha256: prepared.bootstrapAuthoritySha256 };
  const entry: SuccessorHistoryEntry = { intent, intentSha256: '1'.repeat(64), ticketSha256: '2'.repeat(64),
    ticket: { version: 1, kind: 'machine-successor-start', operationId: intent.operationId, intentSha256: '1'.repeat(64), issuer: intent.issuer },
    claim: { version: 1, kind: 'machine-successor-claim', operationId: intent.operationId, ticketSha256: '2'.repeat(64), recipient: structuredClone(recipient) } };
  let live = true, integrity = true, liveChecks = 0, claims = 0, observations = 0;
  const ports: SuccessorAdmissionPorts = {
    async captureRecipient() { return structuredClone(recipient); },
    async verifyAuthority() { observations++; if (!integrity) throw new Error('Synthetic mask/catalog mismatch'); },
    async latest() { return entry; },
    async assertLive() { liveChecks++; if (!live) throw new Error('Synthetic issuer lost'); },
    async claim(subject) { claims++; if (entry.claim) throw new Error('Claim exists'); entry.claim = { version: 1, kind: 'machine-successor-claim',
      operationId: entry.intent.operationId, ticketSha256: entry.ticketSha256!, recipient: subject }; },
  };
  const admission = new MachineSuccessorAdmission(ports);
  const gate = new MachineOperationGate(new ProtectedStateDirectory(join(tmpdir(), 'gaia-successor-synthetic-runtime')), admission);
  const complete = () => { entry.completion = { version: 1, kind: 'machine-successor-completed', operationId: entry.intent.operationId,
    intentSha256: entry.intentSha256, claimSha256: '3'.repeat(64), previousCompletionSha256: entry.intent.request.previousCompletionSha256,
    recipient: structuredClone(recipient) }; entry.completionSha256 = '4'.repeat(64); };

  return { admission, gate, ports, recipient, entry, complete, setLive(value: boolean) { live = value; },
    corrupt() { integrity = false; }, counts: () => ({ liveChecks, claims, observations }) };
}

test('fresh claimed native startup can authenticate while operation and capacity callbacks remain unavailable', async () => {
  const f = fixture(); await f.admission.assertStartup(); let effects = 0;
  assert.deepEqual(await f.gate.operation(async () => { effects++; return { state: 'running' }; }), { state: 'outcome_unknown', code: 'operation_conflict' });
  await assert.rejects(f.gate.capacity(async () => { effects++; return 1; }), MachineMaintenancePendingError);
  assert.equal(effects, 0); assert.equal(f.counts().liveChecks, 1);
});

test('durable completion opens only its exact native invocation and issuer exit is historical', async t => {
  const f = fixture(); f.complete(); f.setLive(false); let effects = 0, released = 0;
  t.mock.method(MachineHostFileLock, 'acquire', async () => ({ async release() { released++; } }) as MachineHostFileLock);
  assert.deepEqual(await f.gate.operation(async () => { effects++; return { state: 'running' }; }), { state: 'running' });
  assert.equal(await f.gate.capacity(async () => { effects++; return 123; }), 123);
  assert.equal(effects, 2); assert.equal(released, 2); assert.equal(f.counts().liveChecks, 0);
  f.recipient.pid++;
  await assert.rejects(f.gate.operation(async () => { effects++; return { state: 'running' }; }));
  assert.equal(effects, 2);
});

test('actual operation gate revalidates mask/catalog authority after acquiring its flock and releases it on refusal', async t => {
  const f = fixture(); f.complete(); let effects = 0, released = 0;
  t.mock.method(MachineHostFileLock, 'acquire', async () => { f.corrupt(); return { async release() { released++; } } as MachineHostFileLock; });
  await assert.rejects(f.gate.operation(async () => { effects++; return { state: 'running' }; }), /mask\/catalog/);
  assert.equal(effects, 0); assert.equal(released, 1); assert.equal(f.counts().observations, 2);
});

test('issuer loss before startup claim prevents consumption and an existing claim cannot be reused', async () => {
  const f = fixture(); f.entry.claim = undefined; f.setLive(false);
  await assert.rejects(f.admission.claimBootstrap(f.recipient.selectionSha256), /issuer lost/); assert.equal(f.counts().claims, 0);
  f.setLive(true); await f.admission.claimBootstrap(f.recipient.selectionSha256); assert.equal(f.counts().claims, 1);
  await assert.rejects(f.admission.claimBootstrap(f.recipient.selectionSha256)); assert.equal(f.counts().claims, 1);
});

test('manual restart refuses the historical invocation while explicit fresh restart still needs a fresh claim and completion', async () => {
  const f = fixture(); f.complete(); f.recipient.pid++; f.recipient.startTime = '3'; f.recipient.invocationId = 'd'.repeat(32);
  await assert.rejects(f.admission.assertStartup());
  const next = createSuccessorHandoff({ ...f.entry.intent.request, action: 'restart', previousCompletionSha256: f.entry.completionSha256! },
    f.entry.intent.preparation, f.entry.intent.prepared, f.entry.intent.issuer);
  f.entry.intent = next; f.entry.claim = undefined; f.entry.completion = undefined; f.entry.completionSha256 = undefined;
  await f.admission.claimBootstrap(f.recipient.selectionSha256); await f.admission.assertStartup();
  await assert.rejects(f.admission.assertAbsent(), MachineMaintenancePendingError);
  f.complete(); await f.admission.assertAbsent();
});

test('foreign pending catalog entries and direct/container contexts never receive a weaker fallback', async () => {
  const f = fixture(); f.complete(); let effects = 0;
  f.ports.verifyAuthority = async () => { throw new MachineMaintenancePendingError(); };
  assert.deepEqual(await f.gate.operation(async () => { effects++; return { state: 'running' }; }), { state: 'outcome_unknown', code: 'operation_conflict' });
  f.ports.captureRecipient = async () => { throw new Error('Native context unavailable'); };
  await assert.rejects(f.admission.assertStartup(), /Native context/); assert.equal(effects, 0);
});
