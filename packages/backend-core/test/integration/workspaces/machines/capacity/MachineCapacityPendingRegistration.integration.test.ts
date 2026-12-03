import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Knex } from 'knex';
import { MachineCapacityClosedFixture } from '../support/MachineCapacityClosedFixture.js';
import { MachineCapacityRegistrationService } from '../../../../../src/modules/workspaces/application/services/machines/MachineCapacityRegistrationService.js';
import { KnexMachineCapacityRegistrationRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineCapacityRegistrationRepository.js';
import { KnexComputerRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { WorkspaceExecutionProfileRegistry } from '../../../../../src/modules/workspaces/domain/policies/WorkspaceExecutionProfileRegistry.js';
import { up, down } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000300_add_pending_machine_capacity_registration.js';
import { up as capacityReports } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000200_add_closed_machine_capacity_reports.js';
import { KnexMachineConnectionRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/connections/KnexMachineConnectionRepository.js';
import { MachineConnectionService } from '../../../../../src/modules/workspaces/application/services/machines/MachineConnectionService.js';
import { capacityPolicyReference, operationDigest } from '@gaia-framework/workspace-machine-protocol';

const enabled = process.env.GAIA_RUN_MACHINE_CAPACITY_PENDING_PG === 'true';
const registrations = 'workspace_machine_capacity_registrations', policies = 'workspace_machine_capacity_policies';
function service(f: MachineCapacityClosedFixture, database: Knex = f.first) {
  const spec = f.operation();
  assert(spec.kind === 'workspace.ensure');
  const profiles = new WorkspaceExecutionProfileRegistry([{
    id: 'fixture', revision: 'one', provider: 'docker', enabled: true,
    machine: { architecture: 'linux/amd64', ...spec.spec }, capabilities: {
      gui: false, durableStorage: true,
      symbolicLinks: true, storageKind: 'machine-ext4', isolation: 'dedicated-machine'
    }
  }], 'fixture');
  return new MachineCapacityRegistrationService(new KnexComputerRepository(database), profiles, new KnexMachineCapacityRegistrationRepository(database));
}

function request(f: MachineCapacityClosedFixture, policyId = f.policyId) {
  return {
    policyId, computerId: f.computerId,
    machineId: f.machine.id, assignmentGeneration: 1, expectedComputerRevision: 0, configDigest: 'b'.repeat(64),
    total: { cpuMillis: 2000, memoryBytes: 1073741824 }
  };
}

function approval(f: MachineCapacityClosedFixture, database: Knex = f.first, policyId = f.policyId) {
  return service(f, database).approvePending(f.machine.userId, request(f, policyId));
}

describe('PostgreSQL pending capacity policy approval (still closed, no active reservations)', () => {
  let fixture: MachineCapacityClosedFixture | undefined;
  beforeEach(async function() {
    this.timeout(30000);
    if (!enabled) {
      this.skip();
      return;
    }
    const url = process.env.GAIA_MACHINE_CAPACITY_PENDING_POSTGRES_URL, proofRoot = process.env.GAIA_MACHINE_CAPACITY_PENDING_PROOF_ROOT;
    assert(url && proofRoot, 'Explicit fresh owned pending-registration PostgreSQL fixture required');
    fixture = new MachineCapacityClosedFixture(url);
    await fixture.start(proofRoot);
    await capacityReports(fixture.first);
    await up(fixture.first);
  });
  afterEach(async function() {
    const f = fixture;
    fixture = undefined;
    if (!f) return;
    const failures: unknown[] = [];
    try {
      await writeFile(join(f.directory, 'pending-registration-sql-snapshot.json'),
        JSON.stringify(await f.first(registrations).select('*'), null, 2), { flag: 'wx' });
    } catch (error) { failures.push(error); }
    try { await f.retain(this.currentTest?.title ?? 'unknown', this.currentTest?.state ?? 'unknown'); } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failures, 'Pending registration evidence/pool close failed');
  });
  function current() {
    assert(fixture);
    return fixture;
  }
  it('projects the same owner policy through another pool without creating admission authority', async () => {
    const f = current(), reader = service(f, f.second);
    const initial = await reader.inspectOwned(f.machine.userId, f.computerId);
    assert.equal(initial.status, 'unregistered');
    assert.equal(initial.policy, null);
    assert.equal(initial.activationGeneration, null);
    const approved = await approval(f), status = await reader.inspectOwned(f.machine.userId, f.computerId);
    assert.equal(status.status, 'pending');
    assert.equal(status.machineId, f.machine.id);
    assert.deepEqual(status.policy, {
      id: approved.approval.policy.id, revision: 1,
      digest: approved.approval.policyDigest, total: approved.approval.policy.total
    });
    assert.deepEqual(status.held, { generations: '0', cpuMillis: '0', memoryBytes: '0' });
    assert.equal(status.activationGeneration, null);
    assert.equal(await f.first('workspace_machine_capacity_state').first(), undefined);
    assert.equal(await f.first('workspace_machine_capacity_reservations').first(), undefined);
    assert.equal(await new KnexMachineCapacityRegistrationRepository(f.second).inspectOwnedStatus(f.computerId, 'foreign'), null);
    await assert.rejects(reader.inspectOwned('foreign', f.computerId), /Computer not found/);
  });
  it('projects all held generations and exact large decimal sums across prior assignments', async () => {
    const f = current();
    await f.insertPolicy();
    await f.insertPolicy(f.first, 2);
    const historicalMachine = {
      ...f.machine, id: randomUUID(), assignmentGeneration: 2,
      publicKey: 'SYNTHETIC_HISTORICAL_MACHINE', status: 'revoked'
    };
    await f.first('workspace_execution_machines').insert(historicalMachine);
    await f.first('workspace_machine_capacity_reservations').insert([
      { ...f.hold(1), memoryBytes: '9007199254740993' },
      { ...f.hold(2, 2), machineId: historicalMachine.id, assignmentGeneration: 2 },
    ]);
    const status = await service(f, f.second).inspectOwned(f.machine.userId, f.computerId);
    assert.equal(status.status, 'reconciliation-required');
    assert.equal(status.policy, null);
    assert.deepEqual(status.held, { generations: '2', cpuMillis: '2000', memoryBytes: '9007199791611905' });
    assert.equal(status.activationGeneration, null);
  });
  it('does not interpret any stored phase label as native admission', async () => {
    const f = current();
    await f.insertPolicy();
    await f.insertState('active');
    const status = await service(f, f.second).inspectOwned(f.machine.userId, f.computerId);
    assert.equal(status.status, 'reconciliation-required');
    assert.equal(status.activationGeneration, null);
    assert.equal(status.policy, null);
  });
  it('atomically stores owner approval and policy without inventing state, watermark, inventory or holds', async () => {
    const f = current(), saved = await approval(f);
    assert.equal(saved.phase, 'pending');
    assert.equal(saved.admission, 'closed-prerequisites');
    assert.equal(saved.inventoryVerified, false);
    assert.equal(Number((await f.first(policies).count({ count: '*' }).first())?.count), 1);
    assert.equal(Number((await f.first(registrations).count({ count: '*' }).first())?.count), 1);
    assert.equal(await f.first('workspace_machine_capacity_state').first(), undefined);
    assert.equal(await f.first('workspace_machine_capacity_reservations').first(), undefined);
    const row = await f.first(policies).first();
    assert.deepEqual(row.inventoryReference, { version: 1, status: 'awaiting-protected-reconciliation' });
  });
  it('rolls back policy insertion when the actual registration insert cannot commit', async () => {
    const f = current();
    await f.first.schema.alterTable(registrations, table => table.check('false', {}, 'synthetic_pending_insert_failure'));
    await assert.rejects(approval(f), /synthetic_pending_insert_failure/);
    assert.equal(await f.first(policies).first(), undefined);
    assert.equal(await f.first(registrations).first(), undefined);
  });
  it('clamps a real legacy heartbeat after approved pending policy without creating reconciled state', async () => {
    const f = current(), channels = new MachineConnectionService(new KnexMachineConnectionRepository(f.first));
    const computer = await new KnexComputerRepository(f.first).findOwned(f.computerId, f.machine.userId);
    assert(computer);
    await channels.observe(f.machine, f.connection, { availableCpuMillis: 2000, availableMemoryBytes: 1073741824, storageReady: true });
    assert(await channels.findFresh(computer, 45000));
    await approval(f);
    assert.equal(await channels.findFresh(computer, 45000), null, 'Pending authority also excludes the prior ready observation');
    const observed = { availableCpuMillis: 2000, availableMemoryBytes: 1073741824, storageReady: true };
    await channels.observe(f.machine, f.connection, observed);
    const row = await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId }).first();
    assert.equal(row.availableCpuMillis, 0);
    assert.equal(Number(row.availableMemoryBytes), 0);
    assert.equal(Boolean(row.storageReady), false);
    assert.equal(observed.storageReady, true);
    assert.equal(row.closedCapacityReport, null);
    assert.equal(row.closedCapacityObservedAt, null);
    assert.equal((await channels.findManagement(computer, 45000))?.connectionId, f.connection.connectionId);
    await channels.assertCurrent(f.machine, f.connection);
    assert.equal(await f.first('workspace_machine_capacity_state').first(), undefined);
    assert.equal(await f.first('workspace_machine_capacity_reservations').first(), undefined);
  });
  it('typed unavailable report against approved pending policy retains current management without inventing a watermark', async () => {
    const f = current(), saved = await approval(f), channels = new MachineConnectionService(new KnexMachineConnectionRepository(f.first));
    const policy = saved.approval.policy;
    const report = {
      version: 1 as const, assignment: policy.assignment, policy: capacityPolicyReference(policy), total: policy.total,
      netFree: policy.total, inventoryWatermark: 'd'.repeat(64), phase: 'pending-reconciliation' as const, admission: 'closed-prerequisites' as const
    };
    assert.deepEqual(await channels.observeCapacityReport(f.machine, f.connection, report), { status: 'unavailable', admission: 'closed-prerequisites' });
    const computer = await new KnexComputerRepository(f.first).findOwned(f.computerId, f.machine.userId);
    assert(computer);
    assert.equal(await channels.findFresh(computer, 45000), null);
    assert(await channels.findManagement(computer, 45000));
    await channels.assertCurrent(f.machine, f.connection);
    assert.equal(await f.first('workspace_machine_capacity_state').first(), undefined);
    const row = await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId }).first();
    assert.equal(row.closedCapacityReport, null);
    assert.equal(row.closedCapacityObservedAt, null);
    assert.equal(row.availableCpuMillis, 0);
    assert.equal(Number(row.availableMemoryBytes), 0);
    assert.equal(Boolean(row.storageReady), false);
    for (const kind of ['workspace.stop', 'workspace.delete'] as const) {
      if (kind === 'workspace.delete') await f.first('workspace_runs').where({ id: f.workspaceId }).update({ status: 'deleting' });
      const stop = f.operation('workspace.stop'), unsigned = { version: stop.version, id: stop.id, kind, binding: stop.binding };
      const operation = { ...unsigned, requestDigest: operationDigest(unsigned) };
      await f.repository().accept(operation, f.lease);
      assert.equal((await f.repository().findForDispatch(operation.id, f.machine.id))?.operation.id, operation.id);
    }
  });
  it('replays the exact owner approval through independent pools without duplicating either row', async () => {
    const f = current(), results = await Promise.all([approval(f), approval(f, f.second)]);
    assert.deepEqual(results[0], results[1]);
    assert.equal(Number((await f.first(registrations).count({ count: '*' }).first())?.count), 1);
    assert.equal(Number((await f.first(policies).count({ count: '*' }).first())?.count), 1);
  });
  it('refuses a conflicting replay budget without replacing the immutable approval', async () => {
    const f = current(), before = await approval(f);
    await assert.rejects(service(f).approvePending(f.machine.userId, { ...request(f), total: { cpuMillis: 3000, memoryBytes: 1073741824 } }));
    assert.deepEqual(await approval(f), before);
  });
  it('serializes two different approvals for one Computer and commits only one', async () => {
    const f = current(), results = await Promise.allSettled([approval(f), approval(f, f.second, randomUUID())]);
    assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
    assert.equal(results.filter(row => row.status === 'rejected').length, 1);
    assert.equal(Number((await f.first(policies).count({ count: '*' }).first())?.count), 1);
  });
  it('refuses a foreign actor and a revoked machine without inserting policy authority', async () => {
    const f = current();
    await assert.rejects(service(f).approvePending('foreign', request(f)));
    await f.first('workspace_execution_machines').where({ id: f.machine.id }).update({ status: 'revoked' });
    await assert.rejects(approval(f));
    assert.equal(await f.first(policies).first(), undefined);
    assert.equal(await f.first(registrations).first(), undefined);
  });
  it('does not adopt existing policy/history as an independently approved initial registration', async () => {
    const f = current();
    await f.insertPolicy();
    await assert.rejects(approval(f));
    assert.equal(await f.first(registrations).first(), undefined);
  });
  it('closes actual legacy acceptance and delayed dispatch but preserves stop and existing observation', async () => {
    const f = current(), old = f.operation();
    await f.repository().accept(old, f.lease, 'gcm1.SYNTHETIC_NOT_DECRYPTED');
    await approval(f);
    await assert.rejects(f.repository().accept(f.operation(), f.lease, 'gcm1.SYNTHETIC_NOT_DECRYPTED'), /prerequisites are closed/);
    await assert.rejects(f.repository().findForDispatch(old.id, f.machine.id), /prerequisites are closed/);
    const stop = f.operation('workspace.stop');
    await f.repository().accept(stop, f.lease);
    assert.equal((await f.repository().findForDispatch(stop.id, f.machine.id))?.operation.id, stop.id);
    await f.repository().observe(f.machine, { operationId: old.id, requestDigest: old.requestDigest, state: 'outcome_unknown' }, f.connection);
    assert.equal((await f.first('workspace_machine_operations').where({ id: old.id }).first()).state, 'outcome_unknown');
  });
  it('cannot update/delete/truncate pending approval or roll back its persisted authority', async () => {
    const f = current();
    await approval(f);
    await assert.rejects(f.second(registrations).where({ id: f.policyId }).update({ phase: 'active' }), /immutable/);
    await assert.rejects(f.second(registrations).where({ id: f.policyId }).delete(), /immutable/);
    await assert.rejects(f.second.raw('TRUNCATE ??', [registrations]), /immutable/);
    await assert.rejects(down(f.first), /persisted pending machine capacity/);
  });
  it('rejects a raw approval actor substitution before adopting or changing the existing registration', async () => {
    const f = current();
    const before = await approval(f), row = await f.first(registrations).where({ id: f.policyId }).first();
    await assert.rejects(f.second(registrations).insert({ ...row, approval: JSON.stringify({ ...row.approval, approvedBy: 'foreign' }) }), /approval document differs/);
    assert.deepEqual(await approval(f), before);
  });
  it('refuses a marked policy orphan at transaction commit while retaining the original pair', async () => {
    const f = current();
    await approval(f);
    const row = await f.first(policies).where({ id: f.policyId }).first();
    const id = randomUUID();
    await assert.rejects(f.second.transaction(async transaction => {
      await transaction(policies).insert({
        ...row, id, registrationReference: JSON.stringify({
          version: 1,
          kind: 'pending-owner-approval', registrationId: id, policyDigest: row.digest
        }), policy: JSON.stringify(row.policy),
        inventoryReference: JSON.stringify(row.inventoryReference)
      });
    }), /requires its atomic registration/);
    assert.equal(Number((await f.first(policies).count({ count: '*' }).first())?.count), 1);
  });
  it('rechecks the actual Computer revision after an observed cross-pool row-lock wait', async function() {
    this.timeout(20000);
    await revisionRace(current());
  });
  it('returns no pending handoff for genuine absence under a current authenticated SQL fence', async () => {
    const f = current(), repository = new KnexMachineCapacityRegistrationRepository(f.first);
    assert.equal(await repository.findPendingHandoff(f.machine, f.connection), null);
    assert.equal(await f.first(registrations).first(), undefined);
  });
  it('reads only the immutable approved pending row without producing inventory, holds or activation', async () => {
    const f = current(), saved = await approval(f), repository = new KnexMachineCapacityRegistrationRepository(f.first);
    const handoff = await repository.findPendingHandoff(f.machine, f.connection);
    assert(handoff);
    assert.deepEqual(handoff.policy, saved.approval.policy);
    assert.equal(handoff.policyDigest, saved.approval.policyDigest);
    assert.equal(await f.first('workspace_machine_capacity_state').first(), undefined);
    assert.equal(await f.first('workspace_machine_capacity_reservations').first(), undefined);
  });
  it('refuses stale-head, foreign-owner and expired-channel pending handoff reads', async () => {
    const f = current();
    await approval(f);
    const repository = new KnexMachineCapacityRegistrationRepository(f.first);
    await assert.rejects(repository.findPendingHandoff({ ...f.machine, userId: 'foreign-owner' }, f.connection));
    const replacement = await new KnexMachineConnectionRepository(f.first).claim(f.machine, randomUUID(), new Date(Date.now() + 60000));
    await assert.rejects(repository.findPendingHandoff(f.machine, f.connection));
    await f.first('workspace_machine_connections').where({ connectionId: replacement.connectionId }).update({ expiresAt: new Date(0) });
    await assert.rejects(repository.findPendingHandoff(f.machine, replacement));
  });
  it('rechecks approved Computer revision after a real cross-pool wait before returning handoff authority', async function() {
    this.timeout(20000);
    const f = current();
    await approval(f);
    await handoffRevisionRace(f);
  });
});
async function revisionRace(f: MachineCapacityClosedFixture): Promise<void> {
  const transactions: Knex.Transaction[] = [];
  const failures: unknown[] = [];
  let observed: Promise<{ ok: boolean; error?: unknown }> | undefined;
  try {
    const holder = await f.first.transaction();
    transactions.push(holder);
    const waiting = await f.second.transaction();
    transactions.push(waiting);
    await waiting.raw("SET LOCAL statement_timeout = '12s'");
    const holderPid = Number((await holder.raw('select pg_backend_pid() as pid')).rows[0].pid);
    const blockedPid = Number((await waiting.raw('select pg_backend_pid() as pid')).rows[0].pid);
    await holder('workspace_computers').where({ id: f.computerId }).forUpdate().first('id');
    observed = assert.rejects(approval(f, waiting), /Pending machine capacity/).then(() => ({ ok: true }), error => ({ ok: false, error }));
    const blockers = await observeBlocker(f.first, blockedPid, holderPid);
    f.locks.push({ holderPid, blockedPid, blockers });
    await holder('workspace_computers').where({ id: f.computerId }).update({ revision: 1 });
    await holder.commit();
    const result = await observed;
    if (!result.ok) throw result.error;
    assert.equal(await f.first(policies).first(), undefined);
    assert.equal(await f.first(registrations).first(), undefined);
  } catch (error) { failures.push(error); }
  finally { await finishRevisionRace(transactions, observed, failures); }
}

async function finishRevisionRace(transactions: readonly Knex.Transaction[],
  observed: Promise<{ ok: boolean; error?: unknown }> | undefined, failures: unknown[]): Promise<void> {
  for (const transaction of transactions) {
    try { if (!transaction.isCompleted()) await transaction.rollback(); } catch (error) { failures.push(error); }
  }
  if (observed) {
    const result = await observed;
    if (!result.ok && !failures.includes(result.error)) failures.push(result.error);
  }
  if (failures.length) throw new AggregateError(failures, 'Pending registration revision race failed');
}

async function observeBlocker(observer: Knex, blockedPid: number, holderPid: number): Promise<number[]> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const blockers: number[] = (await observer.raw('select pg_blocking_pids(?) as blockers', [blockedPid])).rows[0].blockers;
    if (blockers.includes(holderPid)) return blockers;
    await delay(25);
  }
  throw new Error('Specific pending registration Computer row blocker not observed');
}

async function handoffRevisionRace(f: MachineCapacityClosedFixture): Promise<void> {
  const transactions: Knex.Transaction[] = [], failures: unknown[] = [];
  let observed: Promise<{ ok: boolean; error?: unknown }> | undefined;
  try {
    const holder = await f.first.transaction();
    transactions.push(holder);
    const waiting = await f.second.transaction();
    transactions.push(waiting);
    await waiting.raw("SET LOCAL statement_timeout = '12s'");
    const holderPid = Number((await holder.raw('select pg_backend_pid() as pid')).rows[0].pid);
    const blockedPid = Number((await waiting.raw('select pg_backend_pid() as pid')).rows[0].pid);
    await holder('workspace_computers').where({ id: f.computerId }).forUpdate().first('id');
    observed = assert.rejects(new KnexMachineCapacityRegistrationRepository(waiting).findPendingHandoff(f.machine, f.connection), /Pending machine capacity/)
      .then(() => ({ ok: true }), error => ({ ok: false, error }));
    const blockers = await observeBlocker(f.first, blockedPid, holderPid);
    f.locks.push({ holderPid, blockedPid, blockers });
    await holder('workspace_computers').where({ id: f.computerId }).update({ revision: 1 });
    await holder.commit();
    const result = await observed;
    if (!result.ok) throw result.error;
    assert.equal(Number((await f.first(registrations).count({ count: '*' }).first())?.count), 1);
    assert.equal(await f.first('workspace_machine_capacity_state').first(), undefined);
  } catch (error) { failures.push(error); }
  finally { await finishRevisionRace(transactions, observed, failures); }
}
