import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { operationDigest, type MachineAssignment, type MachineOperation, type WorkspaceConnectionAuthority } from '@gaia-framework/workspace-machine-protocol';
import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { OperationJournal } from '../operations/OperationJournal.js';
import { ProtectedWorkspaceStore } from './ProtectedWorkspaceStore.js';
import { MachineWorkspaceLifecycle } from './MachineWorkspaceLifecycle.js';
import type { EnsureWorkspaceOperation, ManagedWorkspace, WorkspaceMachineRuntime } from './WorkspaceLifecycleContracts.js';

const assignment: MachineAssignment = { machineId: randomUUID(), computerId: randomUUID(), userId: 'owner', assignmentGeneration: 1 };
const image = `sha256:${'a'.repeat(64)}`;
function ensure(workspaceId: string = randomUUID(), generation = 1): EnsureWorkspaceOperation {
  const request = { version: 1 as const, id: randomUUID(), kind: 'workspace.ensure' as const,
    binding: { ...assignment, workspaceId, workspaceGeneration: generation },
    spec: { supervisorImage: image, workloadImage: image, gui: false, cpuMillis: 1000, memoryBytes: 536_870_912 } };
  return { ...request, requestDigest: operationDigest(request) };
}

function authority(operation: MachineOperation): WorkspaceConnectionAuthority {
  return { workspaceId: operation.binding.workspaceId, generation: operation.binding.workspaceGeneration,
    token: 'PRIVATE_RUN_ACCESS'.repeat(3), refreshToken: 'PRIVATE_RUN_REFRESH'.repeat(3),
    expiresAt: new Date(Date.now() + 60_000).toISOString(), httpUrl: 'https://callback.example', websocketUrl: 'wss://callback.example/runner' };
}

function action(one: MachineOperation, kind: 'workspace.stop' | 'workspace.delete' | 'workspace.observe'): MachineOperation {
  const request = { version: 1 as const, id: randomUUID(), kind, binding: one.binding };
  return { ...request, requestDigest: operationDigest(request) };
}

async function fixture(run: (context: Awaited<ReturnType<typeof create>>) => Promise<void>) {
  const context = await create();
  let passed = false;
  try { await run(context); passed = true; }
  finally {
    if (passed) await rm(context.directory, { recursive: true, force: true });
    else console.log(JSON.stringify({ kind: 'machine-lifecycle-unit-failure', directory: context.directory, retained: true }));
  }
}

async function create() {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-machine-lifecycle-'));
  const state = new ProtectedStateDirectory(directory); await state.initialize();
  const store = new ProtectedWorkspaceStore(state), journal = new OperationJournal(state);
  let creates = 0, stops = 0, deletes = 0, failCreate = false;
  const writers = new Map<string, boolean>();
  const runtime: WorkspaceMachineRuntime = {
    async verifyReservations(records) {
      for (const [id, active] of writers) if (active && !records.some(record => record.binding.workspaceId === id)) throw new Error('Unknown writer remains');
    },
    async preflight() {},
    async ensure(workspace) { creates++; writers.set(workspace.binding.workspaceId, true); if (failCreate) throw new Error('Lost Docker response'); },
    async observe(workspace) { return writers.get(workspace.binding.workspaceId) ? 'running' : 'stopped'; },
    async stop(workspace) { stops++; writers.set(workspace.binding.workspaceId, false); },
    async delete(workspace) { assert.equal(writers.get(workspace.binding.workspaceId), false); deletes++; },
    async stopUnallocated(binding) { if (writers.get(binding.workspaceId)) throw new Error('Unknown writer remains'); stops++; },
    async deleteUnallocated(binding) { if (writers.get(binding.workspaceId)) throw new Error('Unknown writer remains'); deletes++; },
  };
  const capacity = { cpuMillis: 2000, memoryBytes: 1_073_741_824 };
  const lifecycle = new MachineWorkspaceLifecycle(journal, store, runtime, capacity);

  return { directory, state, store, journal, runtime, lifecycle, capacity, writers,
    counts: () => ({ creates, stops, deletes }), failCreate: () => { failCreate = true; } };
}

test('atomically reserves simultaneous workspace admissions and retains reservations across agent restart', async () => fixture(async c => {
  const operations = [ensure(), ensure(), ensure()];
  const results = await Promise.all(operations.map(operation => c.lifecycle.execute(operation, assignment, authority(operation))));
  assert.deepEqual(results.map(result => result.state), ['running', 'running', 'rejected']);
  assert.equal(results[2].code, 'capacity_unavailable'); assert.equal(c.counts().creates, 2);
  const restarted = new MachineWorkspaceLifecycle(new OperationJournal(c.state), new ProtectedWorkspaceStore(c.state), c.runtime, c.capacity);
  assert.deepEqual(await restarted.available(), { cpuMillis: 0, memoryBytes: 0 });
  assert.equal((await restarted.execute(operations[0], assignment, authority(operations[0]))).state, 'running');
  assert.deepEqual(await restarted.execute(operations[2], assignment, authority(operations[2])), results[2]);
  assert.equal(c.counts().creates, 2);
  assert(!(await readFile(join(c.directory, 'workspaces', `${operations[0].binding.workspaceId}.json`), 'utf8')).includes('PRIVATE_RUN'));
}));

test('requires explicit stopped-writer proof before a new generation and refuses stale, foreign and deleted bindings', async () => fixture(async c => {
  const one = ensure(), two = ensure(one.binding.workspaceId, 2);
  assert.equal((await c.lifecycle.execute(one, assignment, authority(one))).state, 'running');
  assert.equal((await c.lifecycle.execute(two, assignment, authority(two))).code, 'operation_conflict');
  assert.equal((await c.lifecycle.execute(action(one, 'workspace.stop'), assignment)).state, 'stopped');
  const next = ensure(one.binding.workspaceId, 2);
  assert.equal((await c.lifecycle.execute(next, assignment, authority(next))).state, 'running');
  assert.equal((await c.lifecycle.execute(action(one, 'workspace.stop'), assignment)).code, 'stale_generation');
  const foreign = action(next, 'workspace.delete'); foreign.binding = { ...foreign.binding, userId: 'other' };
  foreign.requestDigest = operationDigest({ version: foreign.version, id: foreign.id, kind: foreign.kind, binding: foreign.binding });
  assert.notEqual((await c.lifecycle.execute(foreign, { ...assignment, userId: 'other' })).state, 'deleted');
  assert.equal((await c.lifecycle.execute(action(next, 'workspace.delete'), assignment)).state, 'deleted');
  assert.equal((await c.lifecycle.execute(action(next, 'workspace.observe'), assignment)).state, 'deleted');
  const revive = ensure(one.binding.workspaceId, 3);
  assert.equal((await c.lifecycle.execute(revive, assignment, authority(revive))).code, 'operation_conflict');
  assert.deepEqual(c.counts(), { creates: 2, stops: 3, deletes: 1 });
}));

test('a lost create response never blindly reprovisions or releases uncertain capacity', async () => fixture(async c => {
  const one = ensure(); c.failCreate();
  const original = await c.lifecycle.execute(one, assignment, authority(one));
  assert.deepEqual(original, { state: 'outcome_unknown', code: 'internal_error' });
  assert.equal((await c.store.find(one.binding.workspaceId))?.state, 'provisioning');

  const restarted = new MachineWorkspaceLifecycle(new OperationJournal(c.state), new ProtectedWorkspaceStore(c.state), c.runtime, c.capacity);
  assert.deepEqual(await restarted.execute(one, assignment, authority(one)), original);
  assert.equal(c.counts().creates, 1);
  assert.deepEqual(await c.lifecycle.available(), { cpuMillis: 1000, memoryBytes: 536_870_912 });
  assert.equal((await c.lifecycle.execute(action(one, 'workspace.stop'), assignment)).state, 'stopped');
  assert.deepEqual(await c.lifecycle.available(), c.capacity);
}));

test('reconciles persisted acceptance without creating resources after a crash, and rejects corrupt reservations', async () => fixture(async c => {
  const one = ensure();
  await c.journal.accept(one, assignment);
  const record: ManagedWorkspace = { binding: one.binding, spec: one.spec, operationId: one.id,
    state: 'provisioning', updatedAt: new Date().toISOString() };
  await c.store.save(record);
  assert.equal((await c.lifecycle.execute(one, assignment, authority(one))).state, 'outcome_unknown');
  assert.equal(c.counts().creates, 0);
  assert.deepEqual(await c.lifecycle.available(), { cpuMillis: 1000, memoryBytes: 536_870_912 });
  await writeFile(join(c.directory, 'workspaces', `${one.binding.workspaceId}.json`), '{');
  await assert.rejects(c.lifecycle.available());
}));

test('a stop accepted before creation prevents a delayed ensure from starting that generation', async () => fixture(async c => {
  const delayed = ensure();
  assert.equal((await c.lifecycle.execute(action(delayed, 'workspace.stop'), assignment)).state, 'stopped');
  const restarted = new MachineWorkspaceLifecycle(new OperationJournal(c.state), new ProtectedWorkspaceStore(c.state), c.runtime, c.capacity);
  assert.notEqual((await restarted.execute(delayed, assignment, authority(delayed))).state, 'running');
  assert.equal(c.counts().creates, 0);
}));

test('a deletion accepted before allocation permanently prevents later generations from recreating that identity', async () => fixture(async c => {
  const delayed = ensure();
  assert.equal((await c.lifecycle.execute(action(delayed, 'workspace.delete'), assignment)).state, 'deleted');
  assert.equal((await c.lifecycle.execute(action(delayed, 'workspace.stop'), assignment)).state, 'stopped');
  const next = ensure(delayed.binding.workspaceId, 2);
  assert.equal((await c.lifecycle.execute(next, assignment, authority(next))).code, 'operation_conflict');
  assert.equal(c.counts().creates, 0); assert.deepEqual(await c.lifecycle.available(), c.capacity);
}));

test('an admission fence never claims an unknown writer stopped or advertises free capacity', async () => fixture(async c => {
  const delayed = ensure(); c.writers.set(delayed.binding.workspaceId, true);
  assert.equal((await c.lifecycle.execute(action(delayed, 'workspace.stop'), assignment)).state, 'outcome_unknown');
  assert.equal((await c.lifecycle.execute(delayed, assignment, authority(delayed))).code, 'stale_generation');
  assert.equal(c.writers.get(delayed.binding.workspaceId), true); assert.equal(c.counts().creates, 0);
  await assert.rejects(c.lifecycle.available(), /Unknown writer remains/);
}));

test('a newer stop fences an older writer and delayed starts without adopting that writer as a new generation', async () => fixture(async c => {
  const original = ensure(), delayed = ensure(original.binding.workspaceId, 2);
  assert.equal((await c.lifecycle.execute(original, assignment, authority(original))).state, 'running');
  const barrier = action(delayed, 'workspace.stop');
  assert.equal((await c.lifecycle.execute(barrier, assignment)).state, 'stopped');
  const saved = await c.store.find(original.binding.workspaceId);
  assert.equal(saved?.binding.workspaceGeneration, 1); assert.equal(saved?.state, 'stopped');
  const restarted = new MachineWorkspaceLifecycle(new OperationJournal(c.state), new ProtectedWorkspaceStore(c.state), c.runtime, c.capacity);
  assert.equal((await restarted.execute(delayed, assignment, authority(delayed))).code, 'stale_generation');
  const replacement = ensure(original.binding.workspaceId, 3);
  assert.equal((await restarted.execute(replacement, assignment, authority(replacement))).state, 'running');
  assert.equal((await restarted.execute(action(original, 'workspace.stop'), assignment)).code, 'stale_generation');
  const deletion = action(ensure(original.binding.workspaceId, 4), 'workspace.delete');
  assert.equal((await restarted.execute(deletion, assignment)).state, 'deleted');
  assert.equal((await restarted.execute(action(deletion, 'workspace.stop'), assignment)).state, 'deleted');
  assert.equal((await restarted.execute(ensure(original.binding.workspaceId, 5), assignment, authority(ensure(original.binding.workspaceId, 5)))).code, 'operation_conflict');
  assert.deepEqual(c.counts(), { creates: 2, stops: 3, deletes: 1 });
}));
