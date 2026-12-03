import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  CapacityAgentFrameSchema, CapacityEnsureOperationSchema, CapacityMachineOperationSchema,
  CapacityOperationObservationSchema, CapacityRetirementOperationSchema, CapacityServerFrameSchema,
  MachineCapacityPolicySchema, MachineCapacityReportSchema, MachineCapacityRetirementProofSchema,
  assertMachineCapacityRetirementProof, capacityPolicyReference, parseCapacityAgentFrame, parseCapacityServerFrame,
} from './capacity.js';
import { capacityOperationDigest, machineCapacityPolicyDigest, machineCapacitySpecDigest } from '../session/signing.js';
import { MachineOperationSchema } from '../session/messages.js';
import { parseServerFrame } from '../test-fixtures/previousSessionFrames.js';

function fixture() {
  const assignment = { machineId: randomUUID(), computerId: randomUUID(), userId: 'capacity-owner', assignmentGeneration: 1 };
  const binding = { ...assignment, workspaceId: randomUUID(), workspaceGeneration: 1 };
  const spec = {
    supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`,
    gui: false, cpuMillis: 1000, memoryBytes: 536_870_912
  };
  const policy = MachineCapacityPolicySchema.parse({
    version: 1, id: randomUUID(), revision: 1, assignment,
    configDigest: 'c'.repeat(64), total: { cpuMillis: 2000, memoryBytes: 1_073_741_824 },
    placement: { profileId: 'machine-fixture', profileRevision: 'one' }, approvedSpecDigest: machineCapacitySpecDigest(spec)
  });
  const reference = capacityPolicyReference(policy), id = randomUUID();
  const unsigned = {
    version: 2 as const, id, kind: 'workspace.ensure' as const, binding,
    policy: reference, reservation: { id: randomUUID(), ensureOperationId: id }, spec, specDigest: machineCapacitySpecDigest(spec)
  };
  const ensure = { ...unsigned, requestDigest: capacityOperationDigest(unsigned) };
  const retireUnsigned = {
    version: 2 as const, id: randomUUID(), kind: 'workspace.stop' as const, binding,
    policy: reference, fenceThroughGeneration: 2,
    retirements: [{ reservationId: ensure.reservation.id, ensureOperationId: ensure.id, workspaceGeneration: 1, specDigest: ensure.specDigest }]
  };
  const retire = { ...retireUnsigned, requestDigest: capacityOperationDigest(retireUnsigned) };
  const proof = {
    version: 1 as const, operationId: retire.id, requestDigest: retire.requestDigest,
    action: retire.kind, binding, policy: reference, fenceThroughGeneration: 2, retirements: retire.retirements,
    admissionReceipt: { binding: { ...binding, workspaceGeneration: 2 }, digest: 'd'.repeat(64) },
    resourceReceipt: {
      binding, digest: 'e'.repeat(64), coverage: 'workspace-absence' as const,
      removed: [{ id: 'f'.repeat(64), role: 'workload' as const, pid: 0 as const, exitCode: 0 }]
    }
  };
  const authority = {
    workspaceId: binding.workspaceId, generation: 1, token: 'PRIVATE_ACCESS'.repeat(3),
    refreshToken: 'PRIVATE_REFRESH'.repeat(3), expiresAt: new Date(Date.now() + 60_000).toISOString(),
    httpUrl: 'https://fixture.invalid', websocketUrl: 'wss://fixture.invalid/runner'
  };

  return { assignment, binding, spec, policy, reference, ensure, retire, proof, authority };
}

function report() {
  const f = fixture();
  return {
    version: 1 as const, assignment: f.assignment, policy: f.reference, total: f.policy.total,
    netFree: { cpuMillis: 500, memoryBytes: 268_435_456 }, inventoryWatermark: 'a'.repeat(64),
    phase: 'active' as const, admission: 'closed-prerequisites' as const
  };
}

test('finite approved TOTAL remains separate from NET-free in a closed report', () => {
  const value = MachineCapacityReportSchema.parse(report());
  assert.equal(value.total.cpuMillis, 2000);
  assert.equal(value.netFree.cpuMillis, 500);
  assert.equal(value.admission, 'closed-prerequisites');
});

test('policy rejects nonfinite, fractional, zero and excessive totals', () => {
  const f = fixture();
  for (const cpuMillis of [0, -1, 100.5, Number.NaN, Number.POSITIVE_INFINITY, 64_001]) {
    assert.equal(MachineCapacityPolicySchema.safeParse({ ...f.policy, total: { ...f.policy.total, cpuMillis } }).success, false);
  }
  assert.equal(MachineCapacityPolicySchema.safeParse({ ...f.policy, total: { ...f.policy.total, memoryBytes: 1 } }).success, false);
});

test('policy digest binds assignment, total and semantic configuration', () => {
  const f = fixture(), digest = machineCapacityPolicyDigest(f.policy);
  assert.notEqual(machineCapacityPolicyDigest({ ...f.policy, configDigest: 'b'.repeat(64) }), digest);
  assert.notEqual(machineCapacityPolicyDigest({ ...f.policy, total: { ...f.policy.total, cpuMillis: 3000 } }), digest);
  assert.notEqual(machineCapacityPolicyDigest({ ...f.policy, assignment: { ...f.assignment, assignmentGeneration: 2 } }), digest);
});

test('strict policy and report refuse caller approval and open-admission labels', () => {
  const f = fixture();
  assert.equal(MachineCapacityPolicySchema.safeParse({ ...f.policy, approved: true }).success, false);
  assert.equal(MachineCapacityReportSchema.safeParse({ ...report(), admission: 'open' }).success, false);
  assert.equal(MachineCapacityReportSchema.safeParse({ ...report(), available: true }).success, false);
});

test('NET-free cannot exceed either finite total dimension', () => {
  assert.equal(MachineCapacityReportSchema.safeParse({ ...report(), netFree: { cpuMillis: 2001, memoryBytes: 0 } }).success, false);
  assert.equal(MachineCapacityReportSchema.safeParse({ ...report(), netFree: { cpuMillis: 0, memoryBytes: 1_073_741_825 } }).success, false);
});

test('a v2 ensure has exact request, spec and reservation identities', () => {
  const f = fixture();
  assert.deepEqual(CapacityEnsureOperationSchema.parse(f.ensure), f.ensure);
  assert.deepEqual(CapacityMachineOperationSchema.parse(f.retire), f.retire);
});

test('request digest is mandatory even when all capacity labels look valid', () => {
  const f = fixture();
  assert.equal(CapacityEnsureOperationSchema.safeParse({ ...f.ensure, requestDigest: 'b'.repeat(64) }).success, false);
});

test('reservation origin is request-digest bound while authorized retry IDs remain representable', () => {
  const f = fixture(), { requestDigest: _digest, ...request } = f.ensure;
  const identity = { ...request, reservation: { ...request.reservation, ensureOperationId: randomUUID() } };
  assert.equal(CapacityEnsureOperationSchema.safeParse({ ...identity, requestDigest: f.ensure.requestDigest }).success, false);
  assert.equal(CapacityEnsureOperationSchema.safeParse({ ...identity, requestDigest: capacityOperationDigest(identity) }).success, true);
  const spec = { ...request, spec: { ...request.spec, cpuMillis: 1500 } };
  assert.equal(CapacityEnsureOperationSchema.safeParse({ ...spec, requestDigest: capacityOperationDigest(spec) }).success, false);
});

test('new ensure contracts do not relax existing strict v1 operations or transport', () => {
  const f = fixture();
  assert.equal(MachineOperationSchema.safeParse(f.ensure).success, false);
  assert.throws(() => parseServerFrame(JSON.stringify({
    version: 2, id: randomUUID(), kind: 'operation.dispatch',
    credentialEpoch: 1, operation: f.ensure, authority: f.authority
  })), /Invalid machine frame/);
});

test('v2 dispatch requires exact supervisor authority only for ensure', () => {
  const f = fixture(), frame = { version: 2, id: randomUUID(), kind: 'operation.dispatch', credentialEpoch: 1, operation: f.ensure };
  assert.equal(CapacityServerFrameSchema.safeParse(frame).success, false);
  assert.equal(CapacityServerFrameSchema.safeParse({ ...frame, authority: f.authority }).success, true);
  assert.equal(CapacityServerFrameSchema.safeParse({ ...frame, authority: { ...f.authority, generation: 2 } }).success, false);
  assert.equal(CapacityServerFrameSchema.safeParse({ ...frame, operation: f.retire, authority: f.authority }).success, false);
});

test('retirement keeps old writer generation distinct from a newer admission fence', () => {
  const f = fixture();
  assertMachineCapacityRetirementProof(f.retire, f.proof);
  assert.equal(f.proof.resourceReceipt.binding.workspaceGeneration, 1);
  assert.equal(f.proof.admissionReceipt.binding.workspaceGeneration, 2);
});

test('proof must match the exact accepted stop identity, digest and requested target list', () => {
  const f = fixture();
  assert.throws(() => assertMachineCapacityRetirementProof(f.retire, { ...f.proof, operationId: randomUUID() }), /does not match/);
  assert.throws(() => assertMachineCapacityRetirementProof(f.retire, { ...f.proof, requestDigest: 'a'.repeat(64) }), /does not match/);
  const changed = { ...f.proof, retirements: [{ ...f.proof.retirements[0], reservationId: randomUUID() }] };
  assert.throws(() => assertMachineCapacityRetirementProof(f.retire, changed), /does not match/);
});

test('retirement targets cannot duplicate a generation or identity', () => {
  const f = fixture(), { requestDigest: _digest, ...request } = f.retire;
  const duplicate = { ...request, retirements: [...request.retirements, { ...request.retirements[0], reservationId: randomUUID() }] };
  assert.equal(CapacityRetirementOperationSchema.safeParse({ ...duplicate, requestDigest: capacityOperationDigest(duplicate) }).success, false);
});

test('a resigned future-generation target cannot exceed admission fence coverage', () => {
  const f = fixture(), { requestDigest: _digest, ...request } = f.retire;
  const future = { ...request, retirements: [{ ...request.retirements[0], workspaceGeneration: 3 }] };
  assert.equal(CapacityRetirementOperationSchema.safeParse({ ...future, requestDigest: capacityOperationDigest(future) }).success, false);
});

test('admission receipt generation must exactly equal fence-through, not current or old writer by guess', () => {
  const f = fixture();
  assert.equal(MachineCapacityRetirementProofSchema.safeParse({
    ...f.proof,
    admissionReceipt: { ...f.proof.admissionReceipt, binding: f.binding }
  }).success, false);
});

test('foreign workspace or assignment resource receipt cannot retire this hold', () => {
  const f = fixture();
  for (const binding of [{ ...f.binding, workspaceId: randomUUID() }, { ...f.binding, userId: 'other' }]) {
    assert.equal(MachineCapacityRetirementProofSchema.safeParse({
      ...f.proof,
      resourceReceipt: { ...f.proof.resourceReceipt, binding }
    }).success, false);
  }
});

test('resource receipt refuses live PIDs, duplicate resources and unknown fields', () => {
  const f = fixture(), resource = f.proof.resourceReceipt;
  assert.equal(MachineCapacityRetirementProofSchema.safeParse({
    ...f.proof,
    resourceReceipt: { ...resource, removed: [{ ...resource.removed[0], pid: 12 }] }
  }).success, false);
  assert.equal(MachineCapacityRetirementProofSchema.safeParse({
    ...f.proof,
    resourceReceipt: { ...resource, removed: [...resource.removed, resource.removed[0]] }
  }).success, false);
  assert.equal(MachineCapacityRetirementProofSchema.safeParse({ ...f.proof, stopped: true }).success, false);
});

test('bare stopped/deleted and unknown-with-proof cannot masquerade as retirement observations', () => {
  const f = fixture(), identity = { operationId: f.retire.id, requestDigest: f.retire.requestDigest };
  assert.equal(CapacityOperationObservationSchema.safeParse({ ...identity, state: 'stopped' }).success, false);
  assert.equal(CapacityOperationObservationSchema.safeParse({ ...identity, state: 'deleted' }).success, false);
  assert.equal(CapacityOperationObservationSchema.safeParse({ ...identity, state: 'outcome_unknown', retirementProof: f.proof }).success, false);
  assert.equal(CapacityOperationObservationSchema.safeParse({ ...identity, state: 'stopped', retirementProof: f.proof }).success, true);
});

test('observation envelope binds terminal proof to the authenticated assignment', () => {
  const f = fixture(), frame = {
    version: 2, id: randomUUID(), kind: 'operation.observed', assignment: f.assignment,
    credential: 'SYNTHETIC_CREDENTIAL'.repeat(3), observation: {
      operationId: f.retire.id,
      requestDigest: f.retire.requestDigest, state: 'stopped', retirementProof: f.proof
    }
  };
  assert.equal(CapacityAgentFrameSchema.safeParse(frame).success, true);
  assert.equal(CapacityAgentFrameSchema.safeParse({ ...frame, assignment: { ...f.assignment, assignmentGeneration: 2 } }).success, false);
});

test('framing is strict, bounded and refuses unsupported versions without reflecting credentials', () => {
  const frame = { version: 2, id: randomUUID(), kind: 'machine.capacity-report', credential: 'SYNTHETIC_CREDENTIAL'.repeat(3), report: report() };
  assert.deepEqual(parseCapacityAgentFrame(JSON.stringify(frame)), frame);
  assert.throws(() => parseCapacityAgentFrame(' '.repeat(65_537)), /exceeds limit/);
  assert.throws(() => parseCapacityServerFrame(JSON.stringify({ ...frame, version: 3 })), error =>
    error instanceof Error && error.message === 'Invalid capacity management frame' && !error.message.includes(frame.credential));
});
