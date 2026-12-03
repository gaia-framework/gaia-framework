import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PendingMachineCapacityHandoffSchema, pendingMachineCapacityReceipt } from './pendingCapacityPolicy.js';
import { machineCapacityPolicyDigest } from '../session/signing.js';
import { parseMachineManagementAgentFrame, parseMachineManagementServerFrame } from '../test-fixtures/previousManagementFrames.js';

function fixture() {
  const policy = {
    version: 1 as const, id: randomUUID(), revision: 1,
    assignment: { computerId: randomUUID(), machineId: randomUUID(), userId: 'owner', assignmentGeneration: 1 },
    configDigest: 'a'.repeat(64), total: { cpuMillis: 2000, memoryBytes: 1073741824 },
    placement: { profileId: 'fixture', profileRevision: 'one' }, approvedSpecDigest: 'b'.repeat(64)
  };
  return { version: 1 as const, registrationId: policy.id, policy, policyDigest: machineCapacityPolicyDigest(policy) };
}
test('pending handoff and receipt carry no fabricated inventory or activation authority', () => {
  const handoff = PendingMachineCapacityHandoffSchema.parse(fixture()), receipt = pendingMachineCapacityReceipt(handoff);
  assert.equal(receipt.phase, 'pending-unreconciled');
  assert.equal(receipt.admission, 'closed-prerequisites');
  assert(!JSON.stringify(receipt).includes('inventory'));
  assert(!JSON.stringify(receipt).includes('active'));
  assert.equal(receipt.policyDigest, handoff.policyDigest);
});
test('pending handoff refuses digest, registration and revision conflicts', () => {
  const f = fixture();
  for (const value of [{ ...f, policyDigest: 'c'.repeat(64) }, { ...f, registrationId: randomUUID() },
  { ...f, policy: { ...f.policy, revision: 2 } }]) assert.throws(() => PendingMachineCapacityHandoffSchema.parse(value));
});
test('management parser wires only pending handoff and keeps v2 workload dispatch closed', () => {
  const frame = { version: 2, id: randomUUID(), kind: 'machine.capacity-policy.pending', credentialEpoch: 1, handoff: fixture() };
  assert.equal(parseMachineManagementServerFrame(JSON.stringify(frame)).kind, frame.kind);
  assert.throws(() => parseMachineManagementServerFrame(JSON.stringify({ ...frame, kind: 'operation.dispatch' })));
  assert.throws(() => parseMachineManagementServerFrame(JSON.stringify({ ...frame, activation: true })));
});
test('pending acknowledgement is strict and credentialed but never a readiness observation', () => {
  const handoff = fixture();
  const frame = {
    version: 2, id: randomUUID(), requestId: randomUUID(), kind: 'machine.capacity-policy.installed',
    credential: 'a'.repeat(32), assignment: handoff.policy.assignment, receipt: pendingMachineCapacityReceipt(handoff)
  };
  assert.equal(parseMachineManagementAgentFrame(JSON.stringify(frame)).kind, frame.kind);
  assert.throws(() => parseMachineManagementAgentFrame(JSON.stringify({ ...frame, credential: '' })));
  assert.throws(() => parseMachineManagementAgentFrame(JSON.stringify({ ...frame, storageReady: true })));
});
test('genuine legacy challenge parsing remains unchanged by pending handoff support', () => {
  const frame = {
    version: 1, id: randomUUID(), kind: 'machine.challenge', nonce: 'a'.repeat(64),
    expiresAt: new Date(Date.now() + 60000).toISOString(), serverAudience: 'wss://fixture.invalid/machines'
  };
  assert.deepEqual(parseMachineManagementServerFrame(JSON.stringify(frame)), frame);
});
