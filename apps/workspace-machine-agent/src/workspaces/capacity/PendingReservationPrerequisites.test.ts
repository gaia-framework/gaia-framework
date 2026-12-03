import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { machineCapacityPolicyDigest, machineCapacitySpecDigest, type MachineAssignment, type MachineCapacityPolicy,
  type PendingMachineCapacityHandoff } from '@gaia-framework/workspace-machine-protocol';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { OperationJournal } from '../../operations/OperationJournal.js';
import { MachineCapacityAdmission } from './MachineCapacityAdmission.js';
import { MachineWorkspaceLifecycle } from '../MachineWorkspaceLifecycle.js';
import { ProtectedWorkspaceStore } from '../ProtectedWorkspaceStore.js';
import type { ManagedWorkspace, MachineReservationInventoryObservation, WorkspaceMachineRuntime } from '../WorkspaceLifecycleContracts.js';

async function fixture(run: (f: Awaited<ReturnType<typeof create>>) => Promise<void>) {
  const f = await create();
  try { await run(f); }
  finally { console.log(JSON.stringify({ kind: 'pending-reservation-prerequisite-fixture', directory: f.directory, retained: true })); }
}

async function create() {
  const directory = await mkdtemp(join(process.env.GAIA_MACHINE_CAPACITY_TEST_ROOT ?? tmpdir(), 'gaia-pending-reservations-'));
  const state = new ProtectedStateDirectory(directory); await state.initialize();
  const assignment: MachineAssignment = { machineId: randomUUID(), computerId: randomUUID(), userId: 'owner', assignmentGeneration: 2 };
  const total = { cpuMillis: 2000, memoryBytes: 1_073_741_824 }, configDigest = 'c'.repeat(64);
  const record: ManagedWorkspace = { binding: { ...assignment, assignmentGeneration: 1, workspaceId: randomUUID(), workspaceGeneration: 1 },
    spec: { supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`, gui: false, cpuMillis: 1000, memoryBytes: 536_870_912 },
    operationId: randomUUID(), state: 'outcome_unknown', updatedAt: '2026-10-26T00:00:00.000Z' };
  const policy: MachineCapacityPolicy = { version: 1, id: randomUUID(), revision: 1, assignment, configDigest, total,
    placement: { profileId: 'fixture', profileRevision: 'one' }, approvedSpecDigest: machineCapacitySpecDigest(record.spec) };
  const handoff: PendingMachineCapacityHandoff = { version: 1, registrationId: policy.id, policy, policyDigest: machineCapacityPolicyDigest(policy) };
  const store = new ProtectedWorkspaceStore(state), admission = new MachineCapacityAdmission(state, { machineId: assignment.machineId, configDigest, total });
  let observations = 0, current = true;
  const observed: Array<readonly ManagedWorkspace[]> = [];
  let duringObservation: (() => Promise<void>) | undefined;
  const runtime: WorkspaceMachineRuntime = {
    async observeReservationInventory(records): Promise<MachineReservationInventoryObservation> {
      observations++; observed.push(records); await duringObservation?.();
      return { kind: 'machine-labelled-docker-containers', machineId: assignment.machineId, completeHostInventory: false, containers: [] };
    },
    async verifyReservations() { throw new Error('The old void verifier is not an inventory observation'); },
    async preflight() { throw new Error('No workload prerequisite action permitted'); },
    async observe() { throw new Error('No workspace mutation permitted'); }, async ensure() { throw new Error('No allocation permitted'); },
    async stop() { throw new Error('No writer stop permitted'); }, async delete() { throw new Error('No storage deletion permitted'); },
    async stopUnallocated() { throw new Error('No writer stop permitted'); }, async deleteUnallocated() { throw new Error('No storage deletion permitted'); },
  };
  const lifecycle = new MachineWorkspaceLifecycle(new OperationJournal(state), store, runtime, total, admission);
  const assertCurrent = () => { if (!current) throw new Error('Original authenticated connection changed'); };

  return { directory, state, assignment, record, handoff, policy, store, admission, runtime, lifecycle, observed,
    observations: () => observations, assertCurrent, disconnect() { current = false; },
    during(action: () => Promise<void>) { duringObservation = action; },
    install: () => lifecycle.installPendingCapacity(handoff, assignment, assertCurrent) };
}

test('pending consumer observes an absent namespace without creating workspaces or granting capacity', async () => fixture(async f => {
  const receipt = await f.install();
  assert.equal(receipt.phase, 'pending-unreconciled'); assert.equal(receipt.admission, 'closed-prerequisites');
  assert.equal(f.observations(), 1); assert(!(await readdir(f.directory)).includes('workspaces'));
  await assert.rejects(f.lifecycle.available(), /capacity_unavailable/);
  const saved = JSON.parse(await readFile(join(f.directory, 'machine-capacity/policy.json'), 'utf8')) as Record<string, unknown>;
  assert.equal(Object.hasOwn(saved, 'inventoryWatermark'), false);
}));

test('strict consumer retains old-assignment unknown reservations without refund or rewriting them', async () => fixture(async f => {
  await f.store.save(f.record); const before = await readFile(join(f.directory, 'workspaces', `${f.record.binding.workspaceId}.json`));
  await f.install(); assert.deepEqual(f.observed[0], [f.record]); assert.equal(f.observed[0][0].binding.assignmentGeneration, 1);
  assert(Object.isFrozen(f.observed[0])); assert(Object.isFrozen(f.observed[0][0].binding));
  assert.deepEqual(await readFile(join(f.directory, 'workspaces', `${f.record.binding.workspaceId}.json`)), before);
  await assert.rejects(f.lifecycle.available(), /capacity_unavailable/);
}));

test('partial record ignored by legacy list refuses pending reconciliation before runtime inspection', async () => fixture(async f => {
  await f.state.replace('workspaces', `${randomUUID()}.json.${randomUUID()}.pending`, '{}');
  assert.deepEqual(await f.store.list(), []);
  await assert.rejects(f.install(), /Incomplete reservation namespace/); assert.equal(f.observations(), 0);
  await assert.rejects(f.admission.report(f.assignment, { cpuMillis: 2000, memoryBytes: 1_073_741_824 }), /capacity_unavailable/);
}));

test('malformed existing reservation is not interpreted as an empty inventory', async () => fixture(async f => {
  await f.state.replace('workspaces', `${randomUUID()}.json`, '{}');
  await assert.rejects(f.install()); assert.equal(f.observations(), 0);
}));

test('a reservation change across actual runtime observation refuses the pending acknowledgement', async () => fixture(async f => {
  await f.store.save(f.record);
  f.during(() => f.store.save({ ...f.record, state: 'stopped' }));
  await assert.rejects(f.install(), /changed/); assert.equal(f.observations(), 1);
}));

test('initially absent namespace appearing empty is not adopted after runtime observation', async () => fixture(async f => {
  f.during(async () => { await f.state.directory('workspaces'); });
  await assert.rejects(f.install(), /Absent reservation namespace appeared/);
}));

test('an existing namespace replaced with identical record bytes cannot be rebound after observation', async () => fixture(async f => {
  await f.store.save(f.record);
  f.during(async () => {
    await rename(join(f.directory, 'workspaces'), join(f.directory, 'retained-original-workspaces'));
    await mkdir(join(f.directory, 'workspaces'), { mode: 0o700 });
    await writeFile(join(f.directory, 'workspaces', `${f.record.binding.workspaceId}.json`), JSON.stringify(f.record), { mode: 0o600 });
  });
  await assert.rejects(f.install(), /changed/);
}));

test('connection expiry or replacement across observation refuses the original acknowledgement', async () => fixture(async f => {
  f.during(async () => { f.disconnect(); });
  await assert.rejects(f.install(), /Original authenticated connection changed/);
}));

test('pending policy change during the scoped prerequisite refuses acknowledgement without an inventory watermark', async () => fixture(async f => {
  f.during(async () => { await writeFile(join(f.directory, 'machine-capacity/policy.json'), '{}'); });
  await assert.rejects(f.install(), /capacity_unavailable/);
  assert.equal(await readFile(join(f.directory, 'machine-capacity/policy.json'), 'utf8'), '{}');
}));

test('legacy runtime lacking the new observation port cannot fabricate a pending prerequisite success', async () => fixture(async f => {
  delete f.runtime.observeReservationInventory;
  await assert.rejects(f.install(), /capacity_unavailable/);
  assert.equal(f.observations(), 0); await assert.rejects(f.lifecycle.available(), /capacity_unavailable/);
}));
