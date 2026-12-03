import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MachineMaintenancePendingError } from '../maintenance/activation/MachineMaintenancePendingError.js';
import { MachineHostFileLock, MachineHostLockBusyError } from '../process/MachineHostFileLock.js';
import { MachineOperationGate } from '../process/MachineOperationGate.js';
import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { machineAgentWork } from './machineAgentWork.js';

type MachineHostLockArguments = Parameters<typeof MachineHostFileLock.acquire>;

/** Shipped callback composition with synthetic admission/flock/disk/lifecycle ports. No host operation runs. */
function fixture() {
  let closed = true, diskCalls = 0, availableCalls = 0, operations = 0;
  const gate = new MachineOperationGate(new ProtectedStateDirectory(join(tmpdir(), 'gaia-callback-unit-port')),
    { async assertAbsent() { if (closed) throw new MachineMaintenancePendingError(); } });
  const callbacks = machineAgentWork(gate, {
    async verify() { diskCalls++; return { mountpoint: '/srv/gaia-data', filesystemUuid: randomUUID(), mountId: 1,
      device: '8:1', availableBytes: 1_000_000_000n, observedAt: new Date().toISOString() }; },
  }, {
    async available() { availableCalls++; return { cpuMillis: 1000, memoryBytes: 134_217_728 }; },
    async execute() { operations++; return { state: 'running', code: 'ok' }; },
  });
  const assignment = { machineId: randomUUID(), computerId: randomUUID(), userId: 'owner', assignmentGeneration: 1 };
  const operation = { version: 1 as const, id: randomUUID(), kind: 'workspace.observe' as const, requestDigest: 'a'.repeat(64),
    binding: { ...assignment, workspaceId: randomUUID(), workspaceGeneration: 1 } };

  return { callbacks, assignment, operation, setClosed(value: boolean) { closed = value; },
    counts: () => ({ diskCalls, availableCalls, operations }) };
}

test('actual agent callback composition advertises zero capacity and runs no disk/workspace callback before handoff completion', async () => {
  const f = fixture();
  assert.deepEqual(await f.callbacks.capacity(), { availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false });
  assert.deepEqual(await f.callbacks.operation(f.operation, f.assignment), { state: 'outcome_unknown', code: 'operation_conflict' });
  assert.deepEqual(f.counts(), { diskCalls: 0, availableCalls: 0, operations: 0 });
});

test('actual agent callback composition opens only through the supplied validated admission gate', async t => {
  const f = fixture(); f.setClosed(false); let released = 0;
  t.mock.method(MachineHostFileLock, 'acquire', async () => ({ async release() { released++; } }) as MachineHostFileLock);
  assert.deepEqual(await f.callbacks.capacity(), { availableCpuMillis: 1000, availableMemoryBytes: 134_217_728, storageReady: true });
  assert.deepEqual(await f.callbacks.operation(f.operation, f.assignment), { state: 'running', code: 'ok' });
  assert.deepEqual(f.counts(), { diskCalls: 1, availableCalls: 1, operations: 1 }); assert.equal(released, 2);
});

test('a closure observed after flock acquisition still advertises zero and suppresses every workload callback', async t => {
  const f = fixture(); f.setClosed(false); let released = 0;
  t.mock.method(MachineHostFileLock, 'acquire', async () => {
    f.setClosed(true); return { async release() { released++; } } as MachineHostFileLock;
  });
  assert.deepEqual(await f.callbacks.capacity(), { availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false });
  assert.deepEqual(f.counts(), { diskCalls: 0, availableCalls: 0, operations: 0 }); assert.equal(released, 1);
});

test('actual pending callback owns the exclusive gate through disk, persistence and receipt return', async t => {
  const gate = new MachineOperationGate(new ProtectedStateDirectory(join(tmpdir(), 'gaia-pending-callback-port')), { async assertAbsent() {} });
  const events: string[] = [];
  t.mock.method(MachineHostFileLock, 'acquire', async (_state: MachineHostLockArguments[0], name: MachineHostLockArguments[1], mode: MachineHostLockArguments[2]) => {
    assert.equal(name, 'operations.lock'); assert.equal(mode, 'exclusive'); events.push('exclusive');
    return { async release() { events.push('release'); } } as MachineHostFileLock;
  });
  const assignment = { machineId: randomUUID(), computerId: randomUUID(), userId: 'owner', assignmentGeneration: 1 };
  const receipt = { registrationId: randomUUID(), policyDigest: 'a'.repeat(64), configDigest: 'b'.repeat(64),
    assignment, phase: 'pending-unreconciled' as const, admission: 'closed-prerequisites' as const };
  const policy = { version: 1 as const, id: receipt.registrationId, revision: 1, assignment, configDigest: receipt.configDigest,
    total: { cpuMillis: 2000, memoryBytes: 1073741824 }, placement: { profileId: 'fixture', profileRevision: 'one' }, approvedSpecDigest: 'c'.repeat(64) };
  const callbacks = machineAgentWork(gate, { async verify() { events.push('disk'); return { mountpoint: '/synthetic',
    filesystemUuid: randomUUID(), mountId: 1, device: '8:1', availableBytes: 1000000000n, observedAt: new Date().toISOString() }; } }, {
    async available() { throw new Error('legacy capacity must not run'); }, async execute() { throw new Error('operation must not run'); },
    async installPendingCapacity(_handoff, _assignment, current) { current(); events.push('durable'); return receipt; },
  });
  assert.deepEqual(await callbacks.installPendingCapacity!({ version: 1, registrationId: policy.id, policy, policyDigest: 'a'.repeat(64) }, assignment, () => {}), receipt);
  assert.deepEqual(events, ['exclusive', 'disk', 'durable', 'release']);
});
test('exclusive pending callback refuses an active operation owner before disk or policy mutation', async t => {
  const gate = new MachineOperationGate(new ProtectedStateDirectory(join(tmpdir(), 'gaia-pending-busy-port')), { async assertAbsent() {} });
  let active = false, release!: () => void; const barrier = new Promise<void>(done => { release = done; });
  t.mock.method(MachineHostFileLock, 'acquire', async (_state: MachineHostLockArguments[0], _name: MachineHostLockArguments[1], mode: MachineHostLockArguments[2]) => {
    if (mode === 'exclusive' && active) throw new MachineHostLockBusyError();
    active = true; return { async release() { active = false; } } as MachineHostFileLock;
  });
  const work = gate.operation(async () => { await barrier; return { state: 'stopped' }; });
  try { await new Promise<void>(done => setImmediate(done)); await assert.rejects(gate.pendingCapacityPolicy(async () => { throw new Error('mutation reached'); }), MachineHostLockBusyError); }
  finally { release(); await work; }
});
