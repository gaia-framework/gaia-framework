import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { parseMachineManagementAgentFrame, parseMachineManagementServerFrame } from '../test-fixtures/previousManagementFrames.js';
import { ClosedMachineCapacityChallengeSchema, assertClosedCapacityRecordBytes } from './closedCapacityReconciliation.js';
import { machineCapacityPolicyDigest } from '../session/signing.js';

function request() {
  const assignment = { machineId: randomUUID(), computerId: randomUUID(), userId: 'owner', assignmentGeneration: 1 };
  const policy = { version: 1 as const, id: randomUUID(), revision: 1, assignment, configDigest: 'a'.repeat(64),
    total: { cpuMillis: 2000, memoryBytes: 1073741824 }, placement: { profileId: 'native', profileRevision: 'one' }, approvedSpecDigest: 'b'.repeat(64) };
  return { version: 1 as const, activationId: randomUUID(), challenge: 'c'.repeat(64), policy, policyDigest: machineCapacityPolicyDigest(policy),
    heldWriters: [], initialConnection: { machineId: assignment.machineId, connectionId: randomUUID(), generation: 1, credentialEpoch: 1 },
    admission: 'closed-prerequisites' as const };
}
test('closed reconciliation capability traverses the existing management parser without owner approval fields', () => {
  const value = request(), frame = { version: 2, id: randomUUID(), kind: 'machine.capacity-reconciliation.request',
    assignment: value.policy.assignment, credential: 'd'.repeat(32) };
  assert.equal(parseMachineManagementAgentFrame(JSON.stringify(frame)).kind, frame.kind);
  assert.throws(() => parseMachineManagementAgentFrame(JSON.stringify({ ...frame, approved: true })));
});
test('authenticated server challenge is explicitly closed and cannot carry an active certificate', () => {
  const frame = { version: 2, id: randomUUID(), kind: 'machine.capacity-reconciliation.challenge', credentialEpoch: 1, request: request() };
  assert.equal(parseMachineManagementServerFrame(JSON.stringify(frame)).kind, frame.kind);
  assert.throws(() => parseMachineManagementServerFrame(JSON.stringify({ ...frame, authority: { active: true } })));
});
test('oversized records fail rather than truncate accepted writer coverage', () => {
  assert.throws(() => assertClosedCapacityRecordBytes({ retained: 'x'.repeat(49152) }), /byte limit/);
  assert.equal(ClosedMachineCapacityChallengeSchema.safeParse({ ...request(), heldWriters: new Array(65).fill({}) }).success, false);
});
test('legacy management still rejects v2 workspace dispatch after closed-arm parser registration', () => {
  assert.throws(() => parseMachineManagementServerFrame(JSON.stringify({ version: 2, id: randomUUID(), kind: 'operation.dispatch',
    credentialEpoch: 1, operation: { version: 2, kind: 'workspace.ensure' } })));
});


import { machineCapacityReconciliationDigest } from './capacityActivation.js';
import { parseAgentFrame, parseServerFrame } from '../test-fixtures/previousSessionFrames.js';

function closedManagementFrames() {
  const value = request(), reconciliation = { version: 1 as const, activationId: value.activationId, challenge: value.challenge,
    policy: value.policy, policyDigest: value.policyDigest,
    installation: { installationId: 'synthetic-installation', configurationSha256: 'a'.repeat(64), bootstrapAuthoritySha256: 'b'.repeat(64),
      bootId: randomUUID(), invocationId: 'c'.repeat(32), pid: 42, processStartTicks: '100', retainedMountIdentity: 'd'.repeat(64) },
    heldWriters: value.heldWriters, protectedWorkspaceDigest: 'a'.repeat(64), operationJournalDigest: 'b'.repeat(64),
    admissionFenceDigest: 'c'.repeat(64), resourceReceiptDigest: 'd'.repeat(64), storageOwnerDigest: 'e'.repeat(64), dockerInventoryDigest: 'f'.repeat(64),
    writerBoundary: 'host-confinement-not-yet-established' as const, admission: 'closed-prerequisites' as const };
  const arm = { version: 1 as const, activationId: value.activationId, reconciliationDigest: machineCapacityReconciliationDigest(reconciliation),
    activationGeneration: 1, policyDigest: value.policyDigest, connection: value.initialConnection, admission: 'closed-prerequisites' as const };
  const authenticated = { version: 2 as const, id: randomUUID(), assignment: value.policy.assignment, credential: 'd'.repeat(32) };
  return {
    request: { ...authenticated, kind: 'machine.capacity-reconciliation.request' as const },
    observed: { ...authenticated, id: randomUUID(), kind: 'machine.capacity-reconciliation.observed' as const, reconciliation },
    challenge: { version: 2 as const, id: randomUUID(), kind: 'machine.capacity-reconciliation.challenge' as const, credentialEpoch: 1, request: value },
    armed: { version: 2 as const, id: randomUUID(), kind: 'machine.capacity-reconciliation.armed' as const, credentialEpoch: 1, arm },
  };
}

test('all four strict closed DATA forms traverse management while legacy workload parsers remain v1-only', () => {
  const frames = closedManagementFrames();
  for (const frame of [frames.request, frames.observed]) {
    const bytes = JSON.stringify(frame);
    assert.deepEqual(parseMachineManagementAgentFrame(bytes), frame);
    assert.throws(() => parseAgentFrame(bytes));
  }
  for (const frame of [frames.challenge, frames.armed]) {
    const bytes = JSON.stringify(frame);
    assert.deepEqual(parseMachineManagementServerFrame(bytes), frame);
    assert.throws(() => parseServerFrame(bytes));
  }
});

test('closed management registration never accepts active/open, unknown, malformed or oversized envelope data', () => {
  const frames = closedManagementFrames();
  const cases = [
    { frame: frames.request, parse: parseMachineManagementAgentFrame },
    { frame: frames.observed, parse: parseMachineManagementAgentFrame },
    { frame: frames.challenge, parse: parseMachineManagementServerFrame },
    { frame: frames.armed, parse: parseMachineManagementServerFrame },
  ];
  for (const { frame, parse } of cases) {
    for (const invalid of [{ ...frame, version: 3 }, { ...frame, version: 4 }, { ...frame, approved: true },
      { ...frame, authority: { active: true } }, { ...frame, padding: 'x'.repeat(65536) },
      { ...frame, kind: 'operation.dispatch' }, { ...frame, kind: 'capacity.operation-dispatch' }]) {
      assert.throws(() => parse(JSON.stringify(invalid)));
    }
  }
  for (const reconciliation of [{ ...frames.observed.reconciliation, admission: 'open' },
    { ...frames.observed.reconciliation, unexpected: true }, { ...frames.observed.reconciliation, policyDigest: '0'.repeat(64) }]) {
    assert.throws(() => parseMachineManagementAgentFrame(JSON.stringify({ ...frames.observed, reconciliation })));
  }
  for (const request of [{ ...frames.challenge.request, admission: 'open' }, { ...frames.challenge.request, unexpected: true },
    { ...frames.challenge.request, policyDigest: '0'.repeat(64) }]) {
    assert.throws(() => parseMachineManagementServerFrame(JSON.stringify({ ...frames.challenge, request })));
  }
  for (const arm of [{ ...frames.armed.arm, admission: 'open' }, { ...frames.armed.arm, phase: 'active' }]) {
    assert.throws(() => parseMachineManagementServerFrame(JSON.stringify({ ...frames.armed, arm })));
  }
  assert.throws(() => parseMachineManagementAgentFrame(JSON.stringify({ version: 2, id: randomUUID(), kind: 'operation.observed' })));
});
