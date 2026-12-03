import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capacityOperationDigest, capacityPolicyReference, machineCapacityPolicyDigest, machineCapacitySpecDigest,
  operationDigest, type CapacityEnsureOperation, type MachineAssignment, type MachineCapacityPolicy,
  type MachineOperation, type PendingMachineCapacityHandoff, type WorkspaceConnectionAuthority } from '@gaia-framework/workspace-machine-protocol';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { OperationJournal } from '../../operations/OperationJournal.js';
import { MachineHostFileLock } from '../../process/MachineHostFileLock.js';
import { MachineOperationGate } from '../../process/MachineOperationGate.js';
import { machineAgentWork } from '../../service/machineAgentWork.js';
import { MachineCapacityAdmission } from './MachineCapacityAdmission.js';
import { MachineWorkspaceLifecycle } from '../MachineWorkspaceLifecycle.js';
import { ProtectedWorkspaceStore } from '../ProtectedWorkspaceStore.js';
import type { ManagedWorkspace, WorkspaceMachineRuntime } from '../WorkspaceLifecycleContracts.js';

async function fixture(run: (value: Awaited<ReturnType<typeof create>>) => Promise<void>) {
  const value = await create();
  try { await run(value); }
  finally { console.log(JSON.stringify({ kind: 'capacity-admission-unit-fixture', directory: value.directory, retained: true })); }
}

async function create() {
  const directory = await mkdtemp(join(process.env.GAIA_MACHINE_CAPACITY_TEST_ROOT ?? tmpdir(), 'gaia-capacity-admission-'));
  const state = new ProtectedStateDirectory(directory); await state.initialize();
  const assignment: MachineAssignment = { machineId: randomUUID(), computerId: randomUUID(), userId: 'owner', assignmentGeneration: 1 };
  const total = { cpuMillis: 2000, memoryBytes: 1_073_741_824 }, configDigest = 'c'.repeat(64);
  const spec = { supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`,
    gui: false, cpuMillis: 1000, memoryBytes: 536_870_912 };
  const request = { version: 1 as const, id: randomUUID(), kind: 'workspace.ensure' as const,
    binding: { ...assignment, workspaceId: randomUUID(), workspaceGeneration: 1 }, spec };
  const operation = { ...request, requestDigest: operationDigest(request) };
  const authority: WorkspaceConnectionAuthority = { workspaceId: request.binding.workspaceId, generation: 1,
    token: 'PRIVATE_ACCESS'.repeat(3), refreshToken: 'PRIVATE_REFRESH'.repeat(3),
    expiresAt: new Date(Date.now() + 60_000).toISOString(), httpUrl: 'https://fixture.invalid', websocketUrl: 'wss://fixture.invalid/runner' };
  const policy: MachineCapacityPolicy = { version: 1, id: randomUUID(), revision: 1, assignment, configDigest, total,
    placement: { profileId: 'fixture', profileRevision: 'one' }, approvedSpecDigest: machineCapacitySpecDigest(spec) };
  const admission = new MachineCapacityAdmission(state, { machineId: assignment.machineId, configDigest, total });
  const store = new ProtectedWorkspaceStore(state), journal = new OperationJournal(state);
  let ensures = 0, stops = 0, deletes = 0, preflight: (() => Promise<void>) | undefined;
  const writers = new Map<string, boolean>();
  const runtime: WorkspaceMachineRuntime = {
    async verifyReservations() {}, async preflight() { await preflight?.(); },
    async ensure(workspace) { ensures++; writers.set(workspace.binding.workspaceId, true); },
    async observe(workspace) { return writers.get(workspace.binding.workspaceId) ? 'running' : 'stopped'; },
    async stop(workspace) { stops++; writers.set(workspace.binding.workspaceId, false); },
    async delete() { deletes++; }, async stopUnallocated() { stops++; }, async deleteUnallocated() { deletes++; },
  };
  const lifecycle = new MachineWorkspaceLifecycle(journal, store, runtime, total, admission);
  function record(phase: 'pending-reconciliation' | 'active', savedPolicy = policy) {
    return { version: 1, phase, policy: savedPolicy, policyDigest: machineCapacityPolicyDigest(savedPolicy), inventoryWatermark: 'd'.repeat(64) };
  }
  async function writePolicy(phase: 'pending-reconciliation' | 'active', savedPolicy = policy) {
    await state.replace('machine-capacity', 'policy.json', JSON.stringify(record(phase, savedPolicy)));
  }
  function action(kind: 'workspace.stop' | 'workspace.delete' | 'workspace.observe'): MachineOperation {
    const value = { version: 1 as const, id: randomUUID(), kind, binding: operation.binding };
    return { ...value, requestDigest: operationDigest(value) };
  }

  return { directory, state, assignment, operation, authority, policy, admission, store, journal, runtime, lifecycle,
    total, configDigest, record, writePolicy, action, counts: () => ({ ensures, stops, deletes }),
    onPreflight(value: () => Promise<void>) { preflight = value; } };
}

async function noAcceptedEffects(f: Awaited<ReturnType<typeof create>>) {
  assert.deepEqual(f.counts(), { ensures: 0, stops: 0, deletes: 0 });
  assert.equal((await readdir(f.directory)).includes('operations'), false);
  assert.equal((await readdir(f.directory)).includes('workspaces'), false);
}

test('non-creating optional read keeps a genuinely absent legacy namespace absent', async () => fixture(async f => {
  const before = await readdir(f.directory);
  assert.equal(await f.state.readExisting('machine-capacity', 'policy.json'), undefined);
  assert.equal(await f.admission.report(f.assignment, f.total), undefined);
  await f.admission.assertLegacyEnsure(f.operation, f.assignment);
  assert.deepEqual(await readdir(f.directory), before); await noAcceptedEffects(f);
}));

test('actual legacy lifecycle remains unchanged with no policy state', async () => fixture(async f => {
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'running');
  assert.equal(f.counts().ensures, 1);
  assert.deepEqual(await f.lifecycle.available(), { cpuMillis: 1000, memoryBytes: 536_870_912 });
  assert.equal((await readdir(f.directory)).includes('machine-capacity'), false);
}));

test('pending policy refuses the actual lifecycle before journal acceptance or allocation', async () => fixture(async f => {
  await f.writePolicy('pending-reconciliation');
  assert.deepEqual(await f.lifecycle.execute(f.operation, f.assignment, f.authority), { state: 'rejected', code: 'capacity_unavailable' });
  await noAcceptedEffects(f);
}));

test('active policy still refuses legacy ensure and does not imply SQL activation', async () => fixture(async f => {
  await f.writePolicy('active');
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).code, 'capacity_unavailable');
  await assert.rejects(f.lifecycle.available(), /capacity_unavailable/); await noAcceptedEffects(f);
}));

test('a delayed sealed legacy ensure cannot bypass the new fence by journal replay', async () => fixture(async f => {
  await f.lifecycle.execute(f.operation, f.assignment, f.authority);
  const path = join(f.directory, 'operations', `${f.operation.id}.json`), before = await readFile(path);
  await f.writePolicy('active');
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'rejected');
  assert.deepEqual(await readFile(path), before); assert.equal(f.counts().ensures, 1);
  assert.equal((await f.store.find(f.operation.binding.workspaceId))?.state, 'running');
}));

test('malformed protected state fails closed without creating an operation receipt', async () => fixture(async f => {
  await f.state.create('machine-capacity', 'policy.json', '{malformed');
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'rejected');
  await assert.rejects(f.lifecycle.available()); await noAcceptedEffects(f);
}));

test('an existing empty policy namespace is uncertain state, not a legacy absence', async () => fixture(async f => {
  await f.state.directory('machine-capacity');
  await assert.rejects(f.state.readExisting('machine-capacity', 'policy.json'), /has no record/);
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'rejected'); await noAcceptedEffects(f);
}));

test('unaccounted private namespace members remain retained and block admission', async () => fixture(async f => {
  await f.writePolicy('active'); await f.state.create('machine-capacity', 'unknown.pending', 'retained');
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'rejected');
  assert.equal(await readFile(join(f.directory, 'machine-capacity', 'unknown.pending'), 'utf8'), 'retained');
  await noAcceptedEffects(f);
}));

test('foreign assignment and machine policy fail even with a recomputed valid policy digest', async () => fixture(async f => {
  await f.writePolicy('active', { ...f.policy, assignment: { ...f.assignment, machineId: randomUUID() } });
  await assert.rejects(f.admission.report(f.assignment, f.total), /capacity_unavailable/);
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'rejected'); await noAcceptedEffects(f);
}));

test('changed protected config or TOTAL cannot be accepted by relabeling policy digest', async () => fixture(async f => {
  await f.writePolicy('active', { ...f.policy, configDigest: 'a'.repeat(64) });
  await assert.rejects(f.admission.report(f.assignment, f.total), /capacity_unavailable/);
  await f.writePolicy('active', { ...f.policy, total: { ...f.total, cpuMillis: 3000 } });
  await assert.rejects(f.admission.report(f.assignment, f.total), /capacity_unavailable/); await noAcceptedEffects(f);
}));

test('policy digest corruption and unexpected record keys fail closed', async () => fixture(async f => {
  await f.state.replace('machine-capacity', 'policy.json', JSON.stringify({ ...f.record('active'), policyDigest: 'a'.repeat(64) }));
  await assert.rejects(f.admission.report(f.assignment, f.total), /capacity_unavailable/);
  await f.state.replace('machine-capacity', 'policy.json', JSON.stringify({ ...f.record('active'), approved: true }));
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'rejected'); await noAcceptedEffects(f);
}));

test('report shows finite TOTAL and independent NET-free while admission remains explicitly closed', async () => fixture(async f => {
  await f.writePolicy('active');
  const report = await f.admission.report(f.assignment, { cpuMillis: 500, memoryBytes: 268_435_456 });
  assert.equal(report?.total.cpuMillis, 2000); assert.equal(report?.netFree.cpuMillis, 500);
  assert.equal(report?.admission, 'closed-prerequisites'); await noAcceptedEffects(f);
}));

test('even a valid matching v2 ensure remains refused before SQL holds and activation exist', async () => fixture(async f => {
  await f.writePolicy('active');
  const request = { version: 2 as const, id: randomUUID(), kind: 'workspace.ensure' as const, binding: f.operation.binding,
    policy: capacityPolicyReference(f.policy), reservation: { id: randomUUID(), ensureOperationId: randomUUID() },
    spec: f.operation.spec, specDigest: machineCapacitySpecDigest(f.operation.spec) };
  const operation: CapacityEnsureOperation = { ...request, requestDigest: capacityOperationDigest(request) };
  await assert.rejects(f.admission.assertCapacityEnsure(operation, f.assignment), /capacity_unavailable/); await noAcceptedEffects(f);
}));

test('corrupt policy does not block explicit observation, stop or delete reconciliation', async () => fixture(async f => {
  await f.lifecycle.execute(f.operation, f.assignment, f.authority);
  await f.state.create('machine-capacity', 'policy.json', '{malformed');
  assert.equal((await f.lifecycle.execute(f.action('workspace.observe'), f.assignment)).state, 'running');
  assert.equal((await f.lifecycle.execute(f.action('workspace.stop'), f.assignment)).state, 'stopped');
  assert.equal((await f.lifecycle.execute(f.action('workspace.delete'), f.assignment)).state, 'deleted');
  assert.deepEqual(f.counts(), { ensures: 1, stops: 2, deletes: 1 });
  await assert.rejects(f.lifecycle.available());
}));

test('policy appearing during awaited preflight prevents protected reservation and allocation', async () => fixture(async f => {
  f.onPreflight(() => f.writePolicy('pending-reconciliation'));
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'rejected');
  assert.equal(await f.store.find(f.operation.binding.workspaceId), undefined); assert.equal(f.counts().ensures, 0);
}));

test('policy appearing after protected reservation save retains uncertainty without allocating', async t => fixture(async f => {
  const save = f.store.save.bind(f.store);
  t.mock.method(f.store, 'save', async (record: ManagedWorkspace) => { await save(record); await f.writePolicy('pending-reconciliation'); });
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'outcome_unknown');
  assert.equal((await f.store.find(f.operation.binding.workspaceId))?.state, 'provisioning');
  assert.equal(f.counts().ensures, 0); await assert.rejects(f.lifecycle.available());
}));

test('shipped callback composition reports zero and storage-not-ready for protected pending policy', async t => fixture(async f => {
  await f.writePolicy('pending-reconciliation'); let released = 0;
  const gate = new MachineOperationGate(new ProtectedStateDirectory(join(f.directory, 'runtime-unit-port')), { async assertAbsent() {} });
  t.mock.method(MachineHostFileLock, 'acquire', async () => ({ async release() { released++; } }) as MachineHostFileLock);
  const work = machineAgentWork(gate, { async verify() { return { mountpoint: '/synthetic', filesystemUuid: randomUUID(),
    mountId: 1, device: '8:1', availableBytes: 1_000_000_000n, observedAt: new Date().toISOString() }; } }, f.lifecycle);
  assert.deepEqual(await work.capacity(), { availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false });
  assert.equal(released, 1); await noAcceptedEffects(f);
}));

test('hardlinked policy file is refused by the actual non-creating protected reader', async () => fixture(async f => {
  await f.writePolicy('active');
  await link(join(f.directory, 'machine-capacity', 'policy.json'), join(f.directory, 'policy-hardlink-retained.json'));
  await assert.rejects(f.admission.report(f.assignment, f.total), /multiple links/);
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'rejected'); await noAcceptedEffects(f);
}));

test('aliased policy directory is refused before journal or allocation', { skip: process.platform === 'win32' }, async () => fixture(async f => {
  const foreign = await mkdtemp(join(tmpdir(), 'gaia-capacity-foreign-'));
  await symlink(foreign, join(f.directory, 'machine-capacity'), 'dir');
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'rejected'); await noAcceptedEffects(f);
}));

test('unsafe POSIX policy permissions are refused without interpreting content as approval', { skip: process.platform === 'win32' }, async () => fixture(async f => {
  await f.writePolicy('active'); await chmod(join(f.directory, 'machine-capacity', 'policy.json'), 0o644);
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'rejected'); await noAcceptedEffects(f);
}));

test('a nonregular policy record is refusal rather than absent legacy state', async () => fixture(async f => {
  await f.state.directory('machine-capacity');
  const file = join(f.directory, 'machine-capacity', 'policy.json');
  const directory = new ProtectedStateDirectory(file); await directory.initialize();
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'rejected'); await noAcceptedEffects(f);
}));


test('closed report snapshots real reserved NET-free without reopening legacy ensure', async () => fixture(async f => {
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'running');
  await f.writePolicy('pending-reconciliation');
  const report = await f.lifecycle.closedCapacityReport(f.assignment);
  assert.deepEqual(report?.total, f.total); assert.deepEqual(report?.netFree, { cpuMillis: 1000, memoryBytes: 536_870_912 });
  assert.equal(report?.admission, 'closed-prerequisites');
  await assert.rejects(f.lifecycle.available()); assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'rejected');
  assert.equal(f.counts().ensures, 1);
}));

test('absent protected policy does not read inventory through the lazy closed reporter', async () => fixture(async f => {
  let snapshots = 0;
  assert.equal(await f.admission.report(f.assignment, async () => { snapshots++; return f.total; }), undefined);
  assert.equal(snapshots, 0); await noAcceptedEffects(f);
}));

test('policy watermark changing during awaited inventory refuses the actual report owner', async () => fixture(async f => {
  await f.writePolicy('pending-reconciliation');
  await assert.rejects(f.admission.report(f.assignment, async () => {
    await f.state.replace('machine-capacity', 'policy.json', JSON.stringify({ ...f.record('pending-reconciliation'), inventoryWatermark: 'e'.repeat(64) }));
    return f.total;
  }), /capacity_unavailable/);
  await noAcceptedEffects(f);
}));

test('actual gated callback reaches the protected closed report producer without creating a journal', async t => fixture(async f => {
  await f.writePolicy('pending-reconciliation'); let released = 0;
  const gate = new MachineOperationGate(new ProtectedStateDirectory(join(f.directory, 'runtime-report-unit-port')), { async assertAbsent() {} });
  t.mock.method(MachineHostFileLock, 'acquire', async () => ({ async release() { released++; } }) as MachineHostFileLock);
  const work = machineAgentWork(gate, { async verify() { return { mountpoint: '/synthetic', filesystemUuid: randomUUID(),
    mountId: 1, device: '8:1', availableBytes: 1_000_000_000n, observedAt: new Date().toISOString() }; } }, f.lifecycle);
  assert(work.closedCapacityReport); const report = await work.closedCapacityReport(f.assignment);
  assert.equal(report?.inventoryWatermark, 'd'.repeat(64)); assert.deepEqual(report?.total, f.total); assert.equal(released, 1);
  await noAcceptedEffects(f);
}));


test('malformed protected report policy still permits actual observe stop and delete reconciliation', async () => fixture(async f => {
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'running');
  await f.state.replace('machine-capacity', 'policy.json', '{');
  await assert.rejects(f.lifecycle.closedCapacityReport(f.assignment), /capacity_unavailable/);
  assert.equal((await f.lifecycle.execute(f.action('workspace.observe'), f.assignment)).state, 'running');
  assert.equal((await f.lifecycle.execute(f.action('workspace.stop'), f.assignment)).state, 'stopped');
  assert.equal((await f.lifecycle.execute(f.action('workspace.delete'), f.assignment)).state, 'deleted');
  assert.deepEqual(f.counts(), { ensures: 1, stops: 2, deletes: 1 });
  assert.equal((await f.lifecycle.execute(f.operation, f.assignment, f.authority)).state, 'rejected');
}));


test('closed report validates an absent reservation namespace without creating state', async t => fixture(async f => {
  await f.writePolicy('pending-reconciliation');
  const before = await readdir(f.directory); let verified = 0;
  t.mock.method(f.runtime, 'verifyReservations', async (records: ManagedWorkspace[]) => { verified++; assert.deepEqual(records, []); });
  const report = await f.lifecycle.closedCapacityReport(f.assignment);
  assert.deepEqual(report?.netFree, f.total); assert.equal(verified, 1);
  assert.deepEqual(new Set(await readdir(f.directory)), new Set(before)); await noAcceptedEffects(f);
}));

test('legacy available keeps its creating reservation-list behavior with absent policy', async t => fixture(async f => {
  let verified = 0;
  t.mock.method(f.runtime, 'verifyReservations', async (records: ManagedWorkspace[]) => { verified++; assert.deepEqual(records, []); });
  assert.deepEqual(await f.lifecycle.available(), f.total); assert.equal(verified, 1);
  const names = await readdir(f.directory); assert(names.includes('workspaces'));
  assert(!names.includes('machine-capacity')); assert(!names.includes('operations'));
}));

test('closed report verifies every existing reservation and retains uncertain NET-free charges', async t => fixture(async f => {
  const states: ManagedWorkspace['state'][] = ['provisioning', 'running', 'outcome_unknown', 'stopped', 'deleted'];
  const records: ManagedWorkspace[] = states.map(state => ({ binding: { ...f.operation.binding, workspaceId: randomUUID() },
    spec: { ...f.operation.spec, cpuMillis: 250, memoryBytes: 134_217_728 }, operationId: randomUUID(), state,
    updatedAt: new Date().toISOString() }));
  for (const record of records) await f.store.save(record);
  const before = await Promise.all(records.map(record => readFile(join(f.directory, 'workspaces', `${record.binding.workspaceId}.json`))));
  let verified: ManagedWorkspace[] = [];
  t.mock.method(f.runtime, 'verifyReservations', async (observed: ManagedWorkspace[]) => { verified = observed; });
  await f.writePolicy('pending-reconciliation'); const report = await f.lifecycle.closedCapacityReport(f.assignment);
  assert.deepEqual(new Set(verified.map(record => record.state)), new Set(states)); assert.equal(verified.length, 5);
  assert.deepEqual(report?.netFree, { cpuMillis: 1250, memoryBytes: 671_088_640 });
  assert.deepEqual(await Promise.all(records.map(record => readFile(join(f.directory, 'workspaces', `${record.binding.workspaceId}.json`)))), before);
  assert.equal((await readdir(f.directory)).includes('operations'), false); assert.deepEqual(f.counts(), { ensures: 0, stops: 0, deletes: 0 });
}));

test('an unknown physical writer refuses a closed report even when reservations are absent', async t => fixture(async f => {
  await f.writePolicy('pending-reconciliation'); const before = await readdir(f.directory);
  t.mock.method(f.runtime, 'verifyReservations', async (records: ManagedWorkspace[]) => { assert.deepEqual(records, []); throw new Error('Unaccounted writer remains'); });
  await assert.rejects(f.lifecycle.closedCapacityReport(f.assignment), /Unaccounted writer remains/);
  assert.deepEqual(new Set(await readdir(f.directory)), new Set(before)); await noAcceptedEffects(f);
}));

test('malformed existing reservations refuse the closed report without rewriting evidence', async () => fixture(async f => {
  await f.writePolicy('pending-reconciliation'); const name = `${randomUUID()}.json`;
  await f.state.create('workspaces', name, '{malformed');
  await assert.rejects(f.lifecycle.closedCapacityReport(f.assignment), SyntaxError);
  assert.equal(await readFile(join(f.directory, 'workspaces', name), 'utf8'), '{malformed');
  assert.equal((await readdir(f.directory)).includes('operations'), false);
}));

test('closed reservation reads refuse hardlinks while the legacy list contract remains unchanged', async () => fixture(async f => {
  const record: ManagedWorkspace = { binding: f.operation.binding, spec: f.operation.spec,
    operationId: f.operation.id, state: 'provisioning', updatedAt: new Date().toISOString() };
  await f.store.save(record); const path = join(f.directory, 'workspaces', `${record.binding.workspaceId}.json`), before = await readFile(path);
  await link(path, join(f.directory, 'retained-reservation-hardlink.json')); await f.writePolicy('pending-reconciliation');
  await assert.rejects(f.lifecycle.closedCapacityReport(f.assignment), /multiple links/);
  assert.deepEqual(await f.store.list(), [record]); assert.deepEqual(await readFile(path), before);
  assert.equal((await readdir(f.directory)).includes('operations'), false);
}));

test('a nonregular reservation namespace refuses a closed report without replacing it', async () => fixture(async f => {
  await f.writePolicy('pending-reconciliation'); const path = join(f.directory, 'workspaces');
  await writeFile(path, 'retained namespace refusal', { flag: 'wx', mode: 0o600 });
  await assert.rejects(f.lifecycle.closedCapacityReport(f.assignment), /not a private directory/);
  assert.equal(await readFile(path, 'utf8'), 'retained namespace refusal');
  assert.equal((await readdir(f.directory)).includes('operations'), false);
}));

test('scoped reservation reads refuse a replacement directory instead of rebinding its identity', async () => fixture(async f => {
  const name = `${randomUUID()}.json`, retained = join(f.directory, 'retained-original-workspaces');
  await f.state.create('workspaces', name, 'retained original');
  await assert.rejects(f.state.readExistingDirectory('workspaces', async (names, readRecord) => {
    assert.equal(names.length, 1); const originalName = names[0]; assert(originalName);
    await rename(join(f.directory, 'workspaces'), retained);
    await new ProtectedStateDirectory(join(f.directory, 'workspaces')).initialize();
    return readRecord(originalName);
  }), /Optional protected-state directory changed during read/);
  assert.equal(await readFile(join(retained, name), 'utf8'), 'retained original');
  assert.deepEqual(await readdir(join(f.directory, 'workspaces')), []);
}));

test('scoped reservation reads propagate namespace disappearance after enumeration without recreating it', async () => fixture(async f => {
  const name = `${randomUUID()}.json`, retained = join(f.directory, 'retained-disappeared-workspaces');
  await f.state.create('workspaces', name, 'retained original');
  await assert.rejects(f.state.readExistingDirectory('workspaces', async (names, readRecord) => {
    assert.equal(names.length, 1); const originalName = names[0]; assert(originalName);
    await rename(join(f.directory, 'workspaces'), retained);
    return readRecord(originalName);
  }), { code: 'ENOENT' });
  assert.equal((await readdir(f.directory)).includes('workspaces'), false);
  assert.equal(await readFile(join(retained, name), 'utf8'), 'retained original');
}));

test('scoped reservation reads refuse an enumerated record disappearing without treating it as free', async () => fixture(async f => {
  const name = `${randomUUID()}.json`, retained = join(f.directory, 'retained-disappeared-reservation.json');
  await f.state.create('workspaces', name, 'retained reservation');
  await assert.rejects(f.state.readExistingDirectory('workspaces', async (names, readRecord) => {
    assert.equal(names.length, 1); const originalName = names[0]; assert(originalName);
    await rename(join(f.directory, 'workspaces', originalName), retained);
    return readRecord(originalName);
  }), /Optional protected-state directory (?:changed during read|record disappeared)/);
  assert.equal(await readFile(retained, 'utf8'), 'retained reservation');
  assert.deepEqual(await readdir(join(f.directory, 'workspaces')), []);
}));

test('scoped reservation reads refuse membership changes before publishing a collected result', async () => fixture(async f => {
  const name = `${randomUUID()}.json`, unexpected = join(f.directory, 'workspaces', 'unexpected.json');
  await f.state.create('workspaces', name, 'retained reservation');
  await assert.rejects(f.state.readExistingDirectory('workspaces', async (names, readRecord) => {
    assert.equal(names.length, 1); const originalName = names[0]; assert(originalName);
    assert.equal(await readRecord(originalName), 'retained reservation');
    await writeFile(unexpected, 'retained unexpected entry', { flag: 'wx', mode: 0o600 });
    return ['tentative collected result'];
  }), /Optional protected-state directory (?:changed during read|entries changed during read)/);
  assert.equal(await readFile(unexpected, 'utf8'), 'retained unexpected entry');
  assert.equal(await readFile(join(f.directory, 'workspaces', name), 'utf8'), 'retained reservation');
}));

// Instance-local test interception delegates the maintained validator with the original lstat Stats.
// It creates the race at the awaited validation boundary; no filesystem implementation is replaced.
type ProtectedDirectoryInfo = import('node:fs').Stats;
async function duringDirectoryValidation(state: ProtectedStateDirectory,
  visit: (path: string, info: ProtectedDirectoryInfo, validate: () => Promise<ProtectedDirectoryInfo>) => Promise<ProtectedDirectoryInfo>,
  run: () => Promise<void>): Promise<void> {
  const original: unknown = Reflect.get(state, 'validateDirectory');
  assert(typeof original === 'function');
  Object.defineProperty(state, 'validateDirectory', { configurable: true,
    value: (path: string, info: ProtectedDirectoryInfo) => visit(path, info, () => Reflect.apply(original, state, [path, info])) });
  try { await run(); } finally { assert(Reflect.deleteProperty(state, 'validateDirectory')); }
}

test('initial observed reservation namespace disappearance before realpath is not optional absence',
  { skip: process.platform === 'win32' }, async () => fixture(async f => {
    await f.state.directory('workspaces');
    const path = join(f.directory, 'workspaces'), retained = join(f.directory, 'retained-before-realpath-workspaces');
    let raced = false, called = false;
    await duringDirectoryValidation(f.state, async (observed, info, validate) => {
      if (observed === path && !raced) { assert(info.isDirectory()); raced = true; await rename(path, retained); }
      return validate();
    }, async () => {
      await assert.rejects(f.state.readExistingDirectory('workspaces', async () => { called = true; return []; }), { code: 'ENOENT' });
    });
    assert(raced); assert.equal(called, false);
    assert.equal((await readdir(f.directory)).includes('workspaces'), false);
    assert.deepEqual(await readdir(retained), []);
  }));

test('a root disappearing before the first absent namespace lstat is refusal rather than free capacity', async () => fixture(async f => {
  const retained = `${f.directory}.retained-before-namespace-root`;
  let raced = false, called = false;
  await duringDirectoryValidation(f.state, async (path, _info, validate) => {
    const result = await validate();
    if (path === f.directory && !raced) { raced = true; await rename(f.directory, retained); }
    return result;
  }, async () => {
    await assert.rejects(f.state.readExistingDirectory('workspaces', async () => { called = true; return []; }), { code: 'ENOENT' });
  });
  assert(raced); assert.equal(called, false); assert.deepEqual(await readdir(retained), []);
}));

test('a replacement root before optional namespace absence cannot replace the original root Stats', async () => fixture(async f => {
  const retained = `${f.directory}.retained-replaced-before-namespace-root`;
  let raced = false, called = false;
  await duringDirectoryValidation(f.state, async (path, _info, validate) => {
    const result = await validate();
    if (path === f.directory && !raced) {
      raced = true; await rename(f.directory, retained); await new ProtectedStateDirectory(f.directory).initialize();
    }
    return result;
  }, async () => {
    await assert.rejects(f.state.readExistingDirectory('workspaces', async () => { called = true; return []; }), /Protected-state root changed during read/);
  });
  assert(raced); assert.equal(called, false);
  assert.deepEqual(await readdir(retained), []); assert.deepEqual(await readdir(f.directory), []);
}));

test('scoped reservation checks refuse replacement of the original root after enumeration', async () => fixture(async f => {
  await f.state.directory('workspaces');
  const retained = `${f.directory}.retained-scoped-root`;
  await assert.rejects(f.state.readExistingDirectory('workspaces', async names => {
    assert.deepEqual(names, []); await rename(f.directory, retained);
    await new ProtectedStateDirectory(f.directory).initialize();
    await new ProtectedStateDirectory(f.directory).directory('workspaces');
    return [];
  }), /Protected-state root changed during read/);
  assert.deepEqual(await readdir(join(retained, 'workspaces')), []);
  assert.deepEqual(await readdir(join(f.directory, 'workspaces')), []);
}));

function pendingHandoff(f: Awaited<ReturnType<typeof create>>): PendingMachineCapacityHandoff {
  return { version: 1, registrationId: f.policy.id, policy: f.policy, policyDigest: machineCapacityPolicyDigest(f.policy) };
}
test('actual pending install writes only a durable immutable fence and leaves reconciliation and admission closed', async () => fixture(async f => {
  const receipt = await f.admission.installPending(pendingHandoff(f), f.assignment, () => {});
  const raw = await readFile(join(f.directory, 'machine-capacity/policy.json'), 'utf8');
  assert.equal(JSON.parse(raw).phase, 'pending-unreconciled'); assert(!raw.includes('inventoryWatermark'));
  assert.equal(receipt.admission, 'closed-prerequisites');
  await assert.rejects(f.admission.report(f.assignment, () => { throw new Error('NET-free must not run'); }));
  await assert.rejects(f.lifecycle.available()); await assert.rejects(f.admission.assertLegacyEnsure(f.operation, f.assignment));
  assert.equal((await f.lifecycle.execute(f.action('workspace.stop'), f.assignment)).state, 'stopped');
  assert.equal(f.counts().ensures, 0);
}));
test('exact pending replay retains original raw bytes and re-syncs before returning a receipt', async t => fixture(async f => {
  const sync = f.state.syncExistingRecord.bind(f.state); let synced = 0;
  t.mock.method(f.state, 'syncExistingRecord', async (...args: Parameters<typeof sync>) => { await sync(...args); synced++; });
  const first = await f.admission.installPending(pendingHandoff(f), f.assignment, () => {});
  const raw = await readFile(join(f.directory, 'machine-capacity/policy.json'));
  assert.deepEqual(await f.admission.installPending(pendingHandoff(f), f.assignment, () => {}), first);
  assert.deepEqual(await readFile(join(f.directory, 'machine-capacity/policy.json')), raw); assert.equal(synced, 2);
}));
test('pending install refuses wrong assignment before publication and never accepts an ensure', async () => fixture(async f => {
  await assert.rejects(f.admission.installPending(pendingHandoff(f), { ...f.assignment, assignmentGeneration: 2 }, () => {}));
  assert(!(await readdir(f.directory)).includes('machine-capacity'));
  await assert.rejects(f.admission.assertLegacyEnsure(f.operation, f.assignment));
}));
test('pending install refuses a server-approved config that differs from the actual host config', async () => fixture(async f => {
  const policy = { ...f.policy, configDigest: 'f'.repeat(64) };
  await assert.rejects(f.admission.installPending({ version: 1, registrationId: policy.id, policy,
    policyDigest: machineCapacityPolicyDigest(policy) }, f.assignment, () => {}));
  await assert.rejects(f.lifecycle.available()); assert(!(await readdir(f.directory)).includes('machine-capacity'));
}));
test('pending install refuses finite TOTAL differing from the configured and physically checked host TOTAL', async () => fixture(async f => {
  const policy = { ...f.policy, total: { ...f.total, cpuMillis: f.total.cpuMillis + 100 } };
  await assert.rejects(f.admission.installPending({ version: 1, registrationId: policy.id, policy,
    policyDigest: machineCapacityPolicyDigest(policy) }, f.assignment, () => {}));
  await assert.rejects(f.admission.report(f.assignment, f.total));
}));
test('conflicting pending approval never overwrites the original protected record', async () => fixture(async f => {
  await f.admission.installPending(pendingHandoff(f), f.assignment, () => {});
  const raw = await readFile(join(f.directory, 'machine-capacity/policy.json'));
  const policy = { ...f.policy, id: randomUUID() };
  await assert.rejects(f.admission.installPending({ version: 1, registrationId: policy.id, policy,
    policyDigest: machineCapacityPolicyDigest(policy) }, f.assignment, () => {}), /conflict/);
  assert.deepEqual(await readFile(join(f.directory, 'machine-capacity/policy.json')), raw);
}));
test('existing legacy protected policy bytes are never replaced by the new pending handoff', async () => fixture(async f => {
  await f.writePolicy('pending-reconciliation'); const raw = await readFile(join(f.directory, 'machine-capacity/policy.json'));
  await assert.rejects(f.admission.installPending(pendingHandoff(f), f.assignment, () => {}), /conflict/);
  assert.deepEqual(await readFile(join(f.directory, 'machine-capacity/policy.json')), raw);
}));
test('extra or malformed pending namespace refuses without repairing or granting an acknowledgement', async () => fixture(async f => {
  await f.state.replace('machine-capacity', 'foreign.json', '{}');
  await assert.rejects(f.admission.installPending(pendingHandoff(f), f.assignment, () => {}), /namespace/);
  assert.deepEqual(await readdir(join(f.directory, 'machine-capacity')), ['foreign.json']);
}));
test('sync failure returns no pending receipt and poisons later admission instead of treating bytes as success', async t => fixture(async f => {
  t.mock.method(f.state, 'syncExistingRecord', async () => { throw Object.assign(new Error('synthetic sync boundary'), { code: 'EIO' }); });
  await assert.rejects(f.admission.installPending(pendingHandoff(f), f.assignment, () => {}), /sync boundary/);
  await assert.rejects(f.admission.installPending(pendingHandoff(f), f.assignment, () => {}), /capacity_unavailable/);
  await assert.rejects(f.admission.report(f.assignment, f.total)); await assert.rejects(f.admission.assertLegacyEnsure(f.operation, f.assignment));
}));
test('loss of authenticated session across the initial protected read refuses before directory creation', async () => fixture(async f => {
  let checks = 0;
  await assert.rejects(f.admission.installPending(pendingHandoff(f), f.assignment, () => { if (++checks === 2) throw new Error('session replaced'); }), /session replaced/);
  assert(!(await readdir(f.directory)).includes('machine-capacity'));
}));
test('new namespace EEXIST race is refused without adopting the newly observed empty directory', async t => fixture(async f => {
  const createRecord = f.state.createNewNamespaceRecord.bind(f.state);
  t.mock.method(f.state, 'createNewNamespaceRecord', async (...args: Parameters<typeof createRecord>) => {
    await mkdir(join(f.directory, 'machine-capacity'), { mode: 0o700 }); return createRecord(...args);
  });
  await assert.rejects(f.admission.installPending(pendingHandoff(f), f.assignment, () => {}), { code: 'EEXIST' });
  assert.deepEqual(await readdir(join(f.directory, 'machine-capacity')), []);
}));
test('existing pending record disappearance before the durability barrier is refused without an empty fallback', async t => fixture(async f => {
  await f.admission.installPending(pendingHandoff(f), f.assignment, () => {});
  const sync = f.state.syncExistingRecord.bind(f.state);
  t.mock.method(f.state, 'syncExistingRecord', async (...args: Parameters<typeof sync>) => { await unlink(join(f.directory, 'machine-capacity/policy.json')); return sync(...args); });
  await assert.rejects(f.admission.installPending(pendingHandoff(f), f.assignment, () => {}));
  await assert.rejects(f.admission.report(f.assignment, f.total));
}));
