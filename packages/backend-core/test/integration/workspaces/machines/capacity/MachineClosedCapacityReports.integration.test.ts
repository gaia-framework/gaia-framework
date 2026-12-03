import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import createKnex, { type Knex } from 'knex';
import { capacityPolicyReference, machineCapacityPolicyDigest, type MachineCapacityPolicy, type MachineCapacityReport } from '@gaia-framework/workspace-machine-protocol';
import { operationDigest } from '@gaia-framework/workspace-machine-protocol';
import { KnexWorkspaceMachineOperationRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/KnexWorkspaceMachineOperationRepository.js';
import { KnexMachineConnectionRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/connections/KnexMachineConnectionRepository.js';
import { MachineConnectionService } from '../../../../../src/modules/workspaces/application/services/machines/MachineConnectionService.js';
import type { ExecutionMachineIdentity } from '../../../../../src/modules/workspaces/domain/models/machines/ExecutionMachineIdentity.js';
import type { Computer } from '../../../../../src/shared/domain/models/workspaces/Computer.js';
import type { MachineConnectionFence } from '../../../../../src/modules/workspaces/domain/models/machines/MachineConnection.js';
import { up as initial } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260221025678_create_workspace_runs_table.js';
import { up as durable } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261019000100_add_durable_workspaces.js';
import { up as placement } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js';
import { up as computers } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js';
import { up as machines } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000300_add_machine_identities.js';
import { up as operations } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000400_add_machine_workspace_operations.js';
import { up as connections } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000500_add_machine_connections.js';
import { up as workspacePerformance } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261124000200_workspace_performance.js';
import { up as operationLeases } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261024000200_fence_machine_operations_by_workspace_lease.js';
import { up as capacity } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000100_add_machine_capacity_authority.js';
import { up as reports, down as removeReports } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000200_add_closed_machine_capacity_reports.js';

// Real repository transactions with a retained synthetic SQLite fixture. These are NOT PG concurrency,
// trusted registration, physical inventory or active-capacity tests.
describe('Closed capacity observations match independently pinned backend closure', () => {
  let database: Knex, service: MachineConnectionService, machine: ExecutionMachineIdentity, fence: MachineConnectionFence;
  let policy: MachineCapacityPolicy, report: MachineCapacityReport, directory: string, computer: Computer;
  beforeEach(async () => {
    directory = await mkdtemp(join(process.env.GAIA_MACHINE_CAPACITY_TEST_ROOT ?? tmpdir(), 'closed-report-'));
    database = createKnex({ client: 'better-sqlite3', connection: { filename: join(directory, 'reports.sqlite') }, useNullAsDefault: true });
    for (const migrate of [initial, durable, placement, computers, machines, operations, connections, workspacePerformance, operationLeases, capacity, reports]) await migrate(database);
    const createdAt = new Date(), computerId = randomUUID();
    computer = {
      id: computerId, userId: 'owner', name: 'Synthetic closed report',
      placement: { provider: 'docker', profileId: 'fixture', profileRevision: 'one' }, status: 'ready', revision: 0, assignmentGeneration: 1, createdAt, updatedAt: createdAt
    };
    await database('workspace_computers').insert({ ...computer, placement: JSON.stringify(computer.placement) });
    machine = {
      id: randomUUID(), computerId, userId: 'owner', assignmentGeneration: 1, credentialEpoch: 1,
      publicKey: 'SYNTHETIC', architecture: 'linux/amd64', agentVersion: 'fixture', status: 'enrolled', createdAt
    };
    await database('workspace_execution_machines').insert(machine);
    service = new MachineConnectionService(new KnexMachineConnectionRepository(database));
    fence = await service.claim(machine, randomUUID(), new Date(Date.now() + 120_000));
    policy = {
      version: 1, id: randomUUID(), revision: 1, assignment: { machineId: machine.id, computerId, userId: machine.userId, assignmentGeneration: 1 },
      configDigest: 'a'.repeat(64), total: { cpuMillis: 2000, memoryBytes: 1073741824 }, placement: { profileId: 'fixture', profileRevision: 'one' }, approvedSpecDigest: 'b'.repeat(64)
    };
    report = {
      version: 1, assignment: policy.assignment, policy: capacityPolicyReference(policy), total: policy.total,
      netFree: { cpuMillis: 1000, memoryBytes: 536870912 }, inventoryWatermark: 'c'.repeat(64), phase: 'pending-reconciliation', admission: 'closed-prerequisites'
    };
  });
  afterEach(async function() {
    try {
      await writeFile(join(directory, 'public-report-evidence.json'), JSON.stringify({
        case: this.currentTest?.title, state: this.currentTest?.state,
        connections: await database('workspace_machine_connections').select('*'), holds: await database('workspace_machine_capacity_reservations').count({ count: '*' }),
        activeCapacityQualified: false, retained: true
      }, null, 2), { flag: 'wx' });
    } finally { await database?.destroy(); }
  });
  async function pin() {
    const owner = { computerId: machine.computerId, machineId: machine.id, userId: machine.userId, assignmentGeneration: 1 };
    await database('workspace_machine_capacity_policies').insert({
      ...owner, id: policy.id, revision: 1, cpuMillis: policy.total.cpuMillis,
      memoryBytes: String(policy.total.memoryBytes), policy: JSON.stringify(policy), digest: machineCapacityPolicyDigest(policy), configDigest: policy.configDigest,
      approvedSpecDigest: policy.approvedSpecDigest, profileId: 'fixture', profileRevision: 'one', registrationReference: JSON.stringify({ synthetic: true }),
      inventoryReference: JSON.stringify({ synthetic: true }), createdAt: new Date()
    });
    await database('workspace_machine_capacity_state').insert({
      ...owner, policyId: policy.id, policyRevision: 1,
      activationGeneration: '1', phase: 'pending', inventoryWatermark: report.inventoryWatermark, createdAt: new Date()
    });
  }
  const saved = () => database('workspace_machine_connections').where({ connectionId: fence.connectionId }).first();
  async function unavailable(input: MachineCapacityReport) {
    assert.deepEqual(await service.observeCapacityReport(machine, fence, input), { status: 'unavailable', admission: 'closed-prerequisites' });
    const row = await saved();
    assert.equal(row.availableCpuMillis, 0);
    assert.equal(Number(row.availableMemoryBytes), 0);
    assert.equal(Boolean(row.storageReady), false);
    await service.assertCurrent(machine, fence);
  }
  it('persists exact closed TOTAL/config/watermark without changing NET-free readiness or creating a hold', async () => {
    await service.observe(machine, fence, { availableCpuMillis: 700, availableMemoryBytes: 268435456, storageReady: false });
    await pin();
    await service.observeCapacityReport(machine, fence, report);
    const row = await saved();
    assert.deepEqual(JSON.parse(row.closedCapacityReport), report);
    assert(row.closedCapacityObservedAt);
    assert.equal(row.availableCpuMillis, 700);
    assert.equal(Boolean(row.storageReady), false);
    assert.equal(Number((await database('workspace_machine_capacity_reservations').count({ count: '*' }).first())?.count), 0);
    assert.equal((await database('workspace_machine_capacity_state').first()).phase, 'pending');
  });
  it('incoming report cannot register missing backend policy or state', async () => {
    await unavailable(report);
    assert.equal((await saved()).closedCapacityReport, null);
    assert.equal(Number((await database('workspace_machine_capacity_policies').count({ count: '*' }).first())?.count), 0);
  });
  it('forged configuration or TOTAL refuses against the actual backend tuple', async () => {
    await pin();
    await unavailable({ ...report, policy: { ...report.policy, configDigest: 'd'.repeat(64) } });
    await unavailable({ ...report, total: { ...report.total, cpuMillis: 3000 } });
    assert.equal((await saved()).closedCapacityReport, null);
  });
  it('stale inventory watermark never replaces a retained current report', async () => {
    await pin();
    await service.observeCapacityReport(machine, fence, report);
    const before = await saved();
    await unavailable({ ...report, inventoryWatermark: 'd'.repeat(64) });
    const after = await saved();
    assert.equal(after.closedCapacityReport, before.closedCapacityReport);
    assert.equal(after.closedCapacityObservedAt, before.closedCapacityObservedAt);
  });
  it('foreign assignment refuses without creating a report', async () => {
    await pin();
    await assert.rejects(service.observeCapacityReport(machine, fence, { ...report, assignment: { ...report.assignment, assignmentGeneration: 2 } }));
    assert.equal((await saved()).closedCapacityReport, null);
  });
  it('old connection head cannot publish after a replacement claims authority', async () => {
    await pin();
    await service.claim(machine, randomUUID(), new Date(Date.now() + 120_000));
    await assert.rejects(service.observeCapacityReport(machine, fence, report));
    assert.equal((await saved()).closedCapacityReport, null);
  });
  it('expired or disconnected session cannot publish', async () => {
    await pin();
    await service.disconnect(fence);
    await assert.rejects(service.observeCapacityReport(machine, fence, report));
    assert.equal((await saved()).closedCapacityReport, null);
    const current = await service.claim(machine, randomUUID(), new Date(Date.now() + 120_000));
    await database('workspace_machine_connections').where({ connectionId: current.connectionId }).update({ expiresAt: new Date(Date.now() - 1000) });
    await assert.rejects(service.observeCapacityReport(machine, current, report));
  });
  it('credential rotation fences the old session rather than refreshing report authority', async () => {
    await pin();
    await database('workspace_execution_machines').where({ id: machine.id }).update({ credentialEpoch: 2 });
    await assert.rejects(service.observeCapacityReport(machine, fence, report));
    assert.equal((await saved()).closedCapacityReport, null);
  });
  it('malformed backend policy cannot be made valid by an authenticated report', async () => {
    await pin();
    await database('workspace_machine_capacity_policies').where({ id: policy.id }).update({ policy: JSON.stringify({ version: 1 }) });
    await unavailable(report);
    assert.equal((await saved()).closedCapacityReport, null);
  });
  it('backend row and strict policy body cannot disagree on the approved configuration', async () => {
    await pin();
    await database('workspace_machine_capacity_policies').where({ id: policy.id }).update({ configDigest: 'e'.repeat(64) });
    await unavailable(report);
    assert.equal((await saved()).closedCapacityReport, null);
  });
  it('armed and closed labels do not masquerade as a supported active report tuple', async () => {
    await pin();
    for (const phase of ['armed', 'closed']) {
      await database('workspace_machine_capacity_state').where({ computerId: machine.computerId }).update({ phase });
      await unavailable(report);
    }
    assert.equal((await saved()).closedCapacityReport, null);
  });
  it('retained closed observations prevent destructive downgrade of their columns', async () => {
    await pin();
    await service.observeCapacityReport(machine, fence, report);
    await assert.rejects(removeReports(database), /retained closed capacity/);
    assert.deepEqual(JSON.parse((await saved()).closedCapacityReport), report);
  });
  it('unavailable closed tuple retains current SQL authority for actual observe stop and delete intents', async () => {
    await pin();
    await database('workspace_machine_capacity_policies').where({ id: policy.id }).update({ policy: '{' });
    await unavailable(report);
    const workspaceId = randomUUID(), lease = { workspaceId, owner: randomUUID(), generation: 1 };
    await database('workspace_runs').insert({
      id: workspaceId, computerId: machine.computerId, userId: machine.userId, durable: true,
      generation: 1, status: 'starting', runnerProvider: 'docker', runnerImage: 'sha256:' + 'a'.repeat(64),
      lifecycleLeaseOwner: lease.owner, lifecycleLeaseExpiresAt: new Date(Date.now() + 120000)
    });
    const repository = new KnexWorkspaceMachineOperationRepository(database);
    for (const kind of ['workspace.observe', 'workspace.stop', 'workspace.delete'] as const) {
      if (kind === 'workspace.delete') await database('workspace_runs').where({ id: workspaceId }).update({ status: 'deleting' });
      const unsigned = { version: 1 as const, id: randomUUID(), kind, binding: { ...policy.assignment, workspaceId, workspaceGeneration: 1 } };
      const command = { ...unsigned, requestDigest: operationDigest(unsigned) };
      await repository.accept(command, lease);
      assert.equal((await repository.findForDispatch(command.id, machine.id))?.operation.id, command.id);
      const state = kind === 'workspace.delete' ? 'deleted' : kind === 'workspace.stop' ? 'stopped' : 'outcome_unknown';
      assert.equal((await repository.observe(machine, { operationId: command.id, requestDigest: command.requestDigest, state }, fence)).state, state);
    }
    assert.equal(Number((await database('workspace_machine_capacity_reservations').count({ count: '*' }).first())?.count), 0);
  });
  it('generic SQL write failure is not converted into unavailable success', async () => {
    await pin();
    await database.raw("CREATE TRIGGER synthetic_report_write_failure BEFORE UPDATE OF closedCapacityReport ON workspace_machine_connections BEGIN SELECT RAISE(ABORT, 'SYNTHETIC_SQL_FAILURE'); END");
    await assert.rejects(service.observeCapacityReport(machine, fence, report), /SYNTHETIC_SQL_FAILURE/);
    assert.equal((await saved()).closedCapacityReport, null);
  });
  it('malformed report schema still rejects before an unavailable observation can be returned', async () => {
    assert.throws(() => service.observeCapacityReport(machine, fence, { ...report, total: { ...report.total, cpuMillis: Infinity } }), { name: 'ZodError' });
    assert.equal((await saved()).closedCapacityReport, null);
  });

  it('fresh matching report keeps management available on a claim with no legacy heartbeat', async () => {
    await pin();
    assert.equal((await saved()).observedAt, null);
    assert.deepEqual(await service.observeCapacityReport(machine, fence, report), { status: 'recorded', admission: 'closed-prerequisites' });
    assert.equal((await service.findManagement(computer, 45000))?.connectionId, fence.connectionId);
    assert.equal(await service.findFresh(computer, 45000), null);
    await service.assertCurrent(machine, fence);
    const row = await saved();
    assert.equal(row.observedAt, null);
    assert.equal(Boolean(row.storageReady), false);
    assert.equal(row.availableCpuMillis, null);
    assert.equal(row.availableMemoryBytes, null);
  });
  it('fresh matching report keeps management available after the legacy heartbeat becomes stale', async () => {
    await service.observe(machine, fence, { availableCpuMillis: 700, availableMemoryBytes: 268435456, storageReady: false });
    await pin();
    const stale = new Date(Date.now() - 60000);
    await database('workspace_machine_connections').where({ connectionId: fence.connectionId }).update({ observedAt: stale });
    await service.observeCapacityReport(machine, fence, report);
    assert.equal((await service.findManagement(computer, 45000))?.connectionId, fence.connectionId);
    assert.equal(await service.findFresh(computer, 45000), null);
    const row = await saved();
    assert.equal(new Date(row.observedAt).getTime(), stale.getTime());
    assert.equal(row.availableCpuMillis, 700);
    assert.equal(Boolean(row.storageReady), false);
    assert.equal((await database('workspace_machine_capacity_state').first()).phase, 'pending');
    assert.equal(Number((await database('workspace_machine_capacity_reservations').count({ count: '*' }).first())?.count), 0);
  });
  it('management refuses when both legacy and matching-report observations are stale', async () => {
    await pin();
    await service.observeCapacityReport(machine, fence, report);
    const stale = new Date(Date.now() - 60000);
    await database('workspace_machine_connections').where({ connectionId: fence.connectionId }).update({ observedAt: stale, closedCapacityObservedAt: stale });
    assert.equal(await service.findManagement(computer, 45000), null);
    assert.equal(await service.findFresh(computer, 45000), null);
  });
  it('fresh matching report cannot bypass the management owner or assignment', async () => {
    await pin();
    await service.observeCapacityReport(machine, fence, report);
    assert.equal(await service.findManagement({ ...computer, userId: 'foreign' }, 45000), null);
    assert.equal(await service.findManagement({ ...computer, assignmentGeneration: 2 }, 45000), null);
    assert.equal((await service.findManagement(computer, 45000))?.connectionId, fence.connectionId);
  });
  it('matching-report management selection is fenced again after a replacement claims the head', async () => {
    await pin();
    await service.observeCapacityReport(machine, fence, report);
    const selected = await service.findManagement(computer, 45000);
    assert(selected);
    await service.claim(machine, randomUUID(), new Date(Date.now() + 120000));
    assert.equal(await service.findManagement(computer, 45000), null);
    await assert.rejects(service.assertCurrent(machine, selected), /unavailable/);
    await assert.rejects(service.observeCapacityReport(machine, selected, report), /unavailable/);
  });
  it('fresh matching report cannot refresh an expired management connection', async () => {
    await pin();
    await service.observeCapacityReport(machine, fence, report);
    await database('workspace_machine_connections').where({ connectionId: fence.connectionId }).update({ expiresAt: new Date(Date.now() - 1000) });
    assert.equal(await service.findManagement(computer, 45000), null);
    await assert.rejects(service.assertCurrent(machine, fence), /unavailable/);
  });
  it('fresh matching report retains credential epoch enrollment and assignment refusals', async () => {
    await pin();
    await service.observeCapacityReport(machine, fence, report);
    for (const update of [{ credentialEpoch: 2 }, { status: 'revoked' }, { assignmentGeneration: 2 }]) {
      await database('workspace_execution_machines').where({ id: machine.id }).update(update);
      assert.equal(await service.findManagement(computer, 45000), null);
      await assert.rejects(service.assertCurrent(machine, fence), /unavailable/);
      await database('workspace_execution_machines').where({ id: machine.id }).update({ credentialEpoch: 1, status: 'enrolled', assignmentGeneration: 1 });
    }
  });
  it('fresh matching report cannot reopen a disconnected management connection', async () => {
    await pin();
    await service.observeCapacityReport(machine, fence, report);
    await service.disconnect(fence);
    assert.equal(await service.findManagement(computer, 45000), null);
    await assert.rejects(service.assertCurrent(machine, fence), /unavailable/);
  });

});
