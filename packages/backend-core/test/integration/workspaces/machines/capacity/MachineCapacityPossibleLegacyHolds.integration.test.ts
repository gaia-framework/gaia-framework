import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Knex } from 'knex';
import { PendingMachineCapacityUnavailableError } from '../../../../../src/modules/workspaces/domain/models/machines/MachineCapacityRegistration.js';
import { operationDigest } from '@gaia-framework/workspace-machine-protocol';
import { MachineCapacityClosedFixture } from '../support/MachineCapacityClosedFixture.js';
import { MachineCapacityRegistrationService } from '../../../../../src/modules/workspaces/application/services/machines/MachineCapacityRegistrationService.js';
import { KnexMachineCapacityRegistrationRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineCapacityRegistrationRepository.js';
import { KnexComputerRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { WorkspaceExecutionProfileRegistry } from '../../../../../src/modules/workspaces/domain/policies/WorkspaceExecutionProfileRegistry.js';
import { KnexMachineConnectionRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/connections/KnexMachineConnectionRepository.js';
import { up as registrations } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000300_add_pending_machine_capacity_registration.js';
import { up as reports } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000200_add_closed_machine_capacity_reports.js';

const held = 'workspace_machine_capacity_reservations';
const enabled = process.env.GAIA_RUN_MACHINE_CAPACITY_LEGACY_CAPTURE_PG === 'true';
function service(f: MachineCapacityClosedFixture, db: Knex = f.first) {
  const operation = f.operation();
  assert(operation.kind === 'workspace.ensure');
  const profiles = new WorkspaceExecutionProfileRegistry([{
    id: 'fixture', revision: 'one', provider: 'docker', enabled: true,
    machine: { architecture: 'linux/amd64', ...operation.spec }, capabilities: {
      gui: false, durableStorage: true,
      symbolicLinks: true, storageKind: 'machine-ext4', isolation: 'dedicated-machine'
    }
  }], 'fixture');
  return new MachineCapacityRegistrationService(new KnexComputerRepository(db), profiles, new KnexMachineCapacityRegistrationRepository(db));
}

async function approve(f: MachineCapacityClosedFixture) {
  return service(f).approvePending(f.machine.userId, {
    policyId: f.policyId, computerId: f.computerId,
    machineId: f.machine.id, assignmentGeneration: 1, expectedComputerRevision: 0, configDigest: 'b'.repeat(64),
    total: { cpuMillis: 2000, memoryBytes: 1073741824 }
  });
}

async function accepted(f: MachineCapacityClosedFixture) {
  const operation = f.operation();
  await f.repository().accept(operation, f.lease, 'gcm1.SYNTHETIC_NOT_DECRYPTED');
  return operation;
}

async function capture(f: MachineCapacityClosedFixture, db: Knex = f.first) {
  return service(f, db).capturePendingLegacyHolds(f.machine, f.connection);
}

function pendingRaceAction(f: MachineCapacityClosedFixture, waiting: Knex.Transaction, mode?: 'capture' | 'prepare') {
  return mode === 'prepare' ? service(f, waiting).prepareForConnection(f.machine, f.connection) : capture(f, waiting);
}

describe('PostgreSQL conservative legacy SQL holds while activation remains closed', () => {
  let fixture: MachineCapacityClosedFixture | undefined;
  beforeEach(async function() {
    this.timeout(30000);
    if (!enabled) {
      this.skip();
      return;
    }
    const url = process.env.GAIA_MACHINE_CAPACITY_PENDING_POSTGRES_URL, proofRoot = process.env.GAIA_MACHINE_CAPACITY_PENDING_PROOF_ROOT;
    assert(url && proofRoot, 'Fresh dedicated owned PostgreSQL capture fixture required');
    fixture = new MachineCapacityClosedFixture(url);
    await fixture.start(proofRoot);
    await reports(fixture.first);
    await registrations(fixture.first);
  });
  afterEach(async function() {
    const f = fixture;
    fixture = undefined;
    if (f) await f.retain(this.currentTest?.title ?? 'unknown', this.currentTest?.state ?? 'unknown');
  });
  function current() {
    assert(fixture);
    return fixture;
  }
  it('captures an actual accepted ensure as possible unknown held history without inventory or activation', async () => {
    const f = current(), operation = await accepted(f);
    await approve(f);
    const result = await capture(f);
    assert.equal(result.possibleSqlWriters, '1');
    assert.equal(result.insertedHolds, '1');
    assert.equal(result.heldGenerations, '1');
    assert.equal(result.inventoryVerified, false);
    assert.equal(result.admission, 'closed-prerequisites');
    const row = await f.first(held).first();
    assert.equal(row.ensureOperationId, operation.id);
    assert.equal(row.accounting, 'held');
    assert.equal(row.startPhase, 'unknown');
    assert.equal(row.writerGeneration, operation.binding.workspaceGeneration);
    assert.equal(row.acceptanceConnection.kind, 'possible-legacy-sql-writer');
    assert.deepEqual(row.acceptanceConnection.observedConnection, {
      machineId: f.machine.id,
      connectionId: f.connection.connectionId, generation: f.connection.generation, credentialEpoch: f.machine.credentialEpoch
    });
    assert.equal(await f.first('workspace_machine_capacity_state').first(), undefined);
    await assert.rejects(f.repository().accept(f.operation(), f.lease, 'gcm1.SYNTHETIC_NOT_DECRYPTED'), /capacity prerequisites/);
  });
  it('replays through a new current connection without duplicating or rewriting original capture provenance', async () => {
    const f = current();
    await accepted(f);
    await approve(f);
    await capture(f);
    const before = await f.first(held).first();
    f.connection = await new KnexMachineConnectionRepository(f.second).claim(f.machine, randomUUID(), new Date(Date.now() + 60000));
    const result = await capture(f, f.second);
    assert.equal(result.insertedHolds, '0');
    assert.equal(result.heldGenerations, '1');
    assert.deepEqual(await f.first(held).first(), before);
  });
  it('retains failed-looking accepted history and every held row across policy, assignment and writer identities', async () => {
    const f = current(), operation = f.operation();
    assert(operation.kind === 'workspace.ensure');
    const older = { ...f.machine, id: randomUUID(), publicKey: randomUUID(), assignmentGeneration: 2, status: 'revoked' };
    await f.first('workspace_execution_machines').insert(older);
    const unsigned = { version: operation.version, id: operation.id, kind: operation.kind, binding: operation.binding, spec: operation.spec };
    const old = { ...unsigned, binding: { ...operation.binding, machineId: older.id, assignmentGeneration: 2 } };
    const legacy = { ...old, requestDigest: operationDigest(old) };
    await f.first('workspace_machine_operations').insert({ ...f.rawOperation(legacy), state: 'rejected' });
    await approve(f);
    await f.first(held).insert(f.hold(99));
    const result = await capture(f);
    assert.equal(result.possibleSqlWriters, '1');
    assert.equal(result.heldGenerations, '2');
    const row = await f.first(held).where({ ensureOperationId: legacy.id }).first();
    assert.equal(row.machineId, older.id);
    assert.equal(row.assignmentGeneration, 2);
    assert.equal(row.accounting, 'held');
    assert.equal(row.startPhase, 'unknown');
  });
  it('rolls back every inserted hold when distinct accepted ensures conflict on the same writer identity', async () => {
    const f = current();
    await accepted(f);
    await accepted(f);
    await approve(f);
    await assert.rejects(capture(f), /writer history conflicts/);
    assert.equal(await f.first(held).first(), undefined);
    assert.equal((await f.first('workspace_machine_capacity_registrations').first()).phase, 'pending');
  });
  it('rolls back a reservation insert failure while retaining immutable pending policy and legacy intents', async () => {
    const f = current();
    await accepted(f);
    await approve(f);
    await f.first.schema.alterTable(held, table => table.check('false', {}, 'synthetic_legacy_capture_insert_failure'));
    await assert.rejects(capture(f), /synthetic_legacy_capture_insert_failure/);
    assert.equal(await f.first(held).first(), undefined);
    assert.equal(Number((await f.first('workspace_machine_operations').count({ count: '*' }).first())?.count), 1);
    assert.equal((await f.first('workspace_machine_capacity_registrations').first()).phase, 'pending');
  });
  it('never re-holds or amends an existing released-looking generation', async () => {
    const f = current(), operation = await accepted(f);
    await approve(f);
    const old = {
      ...f.hold(1), ensureOperationId: operation.id, requestDigest: operation.requestDigest,
      accounting: 'released', retirementOperationId: randomUUID(), retirementRequestDigest: 'c'.repeat(64),
      retirementProof: JSON.stringify({ SYNTHETIC_STRUCTURAL_ONLY: true }),
      retirementConnection: JSON.stringify({ SYNTHETIC_STRUCTURAL_ONLY: true }), releasedAt: new Date()
    };
    await f.first(held).insert(old);
    const before = await f.first(held).first();
    await assert.rejects(capture(f), error => error instanceof PendingMachineCapacityUnavailableError
      && error.message === 'Original active capacity accounting differs');
    assert.deepEqual(await f.first(held).first(), before);
  });
  it('uses bounded pages without clipping old generations or comparing charges to already NET-free availability', async function() {
    this.timeout(30000);
    const f = current(), template = f.operation();
    assert(template.kind === 'workspace.ensure');
    const rows = Array.from({ length: 101 }, (_, i) => {
      const unsigned = { version: template.version, id: template.id, kind: template.kind, binding: template.binding, spec: template.spec };
      const old = { ...unsigned, id: randomUUID(), binding: { ...template.binding, workspaceGeneration: i + 1 } };
      return f.rawOperation({ ...old, requestDigest: operationDigest(old) });
    });
    await f.first('workspace_machine_operations').insert(rows);
    await approve(f);
    const result = await capture(f);
    assert.equal(result.possibleSqlWriters, '101');
    assert.equal(result.insertedHolds, '101');
    assert.equal(result.heldCpuMillis, '101000');
    assert.equal(result.heldMemoryBytes, String(101n * 536870912n));
    assert.equal(result.inventoryVerified, false);
    assert.equal(await f.first('workspace_machine_capacity_state').first(), undefined);
  });
  it('serializes independent capture calls on the real Computer prefix and retains only one hold', async () => {
    const f = current();
    await accepted(f);
    await approve(f);
    const results = await Promise.all([capture(f), capture(f, f.second)]);
    assert.deepEqual(results.map(r => r.insertedHolds).sort(), ['0', '1']);
    assert.equal(Number((await f.first(held).count({ count: '*' }).first())?.count), 1);
  });
  it('refuses after an observed operation-lock wait outlives the actual current connection expiry', async function() {
    this.timeout(20000);
    const f = current(), operation = await accepted(f);
    await approve(f);
    await expiryRace(f, operation.id);
  });
  it('refuses missing approval, foreign ownership and a replaced current head without inserting holds', async () => {
    const f = current();
    await accepted(f);
    await assert.rejects(capture(f));
    await approve(f);
    const repository = new KnexMachineCapacityRegistrationRepository(f.second);
    await assert.rejects(repository.capturePendingLegacyHolds({ ...f.machine, userId: 'foreign' }, f.connection));
    await new KnexMachineConnectionRepository(f.first).claim(f.machine, randomUUID(), new Date(Date.now() + 60000));
    await assert.rejects(capture(f));
    assert.equal(await f.first(held).first(), undefined);
  });
  it('commits possible SQL writer charges before returning the prepared pending offer and keeps subsequent read lookup pure', async () => {
    const f = current(), operation = await accepted(f);
    await approve(f);
    const handoff = await service(f).prepareForConnection(f.machine, f.connection);
    assert(handoff);
    const saved = await f.first(held).first();
    assert.equal(saved.ensureOperationId, operation.id);
    assert.equal(saved.accounting, 'held');
    assert.equal(handoff.policyDigest, (await approve(f)).approval.policyDigest);
    assert.deepEqual(await service(f).pendingForConnection(f.machine, f.connection), handoff);
    assert.deepEqual(await f.first(held).first(), saved);
    assert.equal(await f.first('workspace_machine_capacity_state').first(), undefined);
  });
  it('returns genuine missing registration without capturing or offering capacity', async () => {
    const f = current();
    await accepted(f);
    assert.equal(await service(f).prepareForConnection(f.machine, f.connection), null);
    assert.equal(await f.first(held).first(), undefined);
  });
  it('rolls back every possible charge when prepared handoff fails on ambiguous original writers', async () => {
    const f = current();
    await accepted(f);
    await accepted(f);
    await approve(f);
    await assert.rejects(service(f).prepareForConnection(f.machine, f.connection), PendingMachineCapacityUnavailableError);
    assert.equal(await f.first(held).first(), undefined);
    assert.equal((await f.first('workspace_machine_capacity_registrations').first()).phase, 'pending');
  });
  it('does not return a prepared handoff after an actual reservation insert failure', async () => {
    const f = current();
    await accepted(f);
    await approve(f);
    await f.first.schema.alterTable(held, table => table.check('false', {}, 'synthetic_offer_insert_failure'));
    await assert.rejects(service(f).prepareForConnection(f.machine, f.connection), /synthetic_offer_insert_failure/);
    assert.equal(await f.first(held).first(), undefined);
    assert.equal(Number((await f.first('workspace_machine_operations').count({ count: '*' }).first())?.count), 1);
  });
  it('serializes repeated independent-pool offers and retains original capture provenance after a new current connection', async () => {
    const f = current();
    await accepted(f);
    await approve(f);
    const offered = await Promise.all([service(f).prepareForConnection(f.machine, f.connection), service(f, f.second).prepareForConnection(f.machine, f.connection)]);
    assert(offered[0]);
    assert.deepEqual(offered[0], offered[1]);
    const original = await f.first(held).first();
    f.connection = await new KnexMachineConnectionRepository(f.second).claim(f.machine, randomUUID(), new Date(Date.now() + 60000));
    assert.deepEqual(await service(f, f.second).prepareForConnection(f.machine, f.connection), offered[0]);
    assert.deepEqual(await f.first(held).first(), original);
    assert.equal(Number((await f.first(held).count({ count: '*' }).first())?.count), 1);
  });
  it('refuses a prepared offer when an observed operation-row wait crosses current credential expiry', async function() {
    this.timeout(20000);
    const f = current(), operation = await accepted(f);
    await approve(f);
    await expiryRace(f, operation.id, 'prepare');
  });
  it('refuses foreign or replaced current authority before prepared offer capture', async () => {
    const f = current();
    await accepted(f);
    await approve(f);
    const repository = new KnexMachineCapacityRegistrationRepository(f.second);
    await assert.rejects(repository.preparePendingHandoff({ ...f.machine, userId: 'foreign' }, f.connection));
    await new KnexMachineConnectionRepository(f.first).claim(f.machine, randomUUID(), new Date(Date.now() + 60000));
    await assert.rejects(service(f).prepareForConnection(f.machine, f.connection));
    assert.equal(await f.first(held).first(), undefined);
  });
});
async function expiryRace(f: MachineCapacityClosedFixture, operationId: string, mode?: 'capture' | 'prepare'): Promise<void> {
  const owned: Knex.Transaction[] = [], failures: unknown[] = [];
  let observed: Promise<{ ok: boolean; error?: unknown }> | undefined;
  try {
    const holder = await f.first.transaction();
    owned.push(holder);
    const waiting = await f.second.transaction();
    owned.push(waiting);
    await holder.raw("SET LOCAL statement_timeout = '12s'");
    await waiting.raw("SET LOCAL statement_timeout = '12s'");
    const holderPid = Number((await holder.raw('select pg_backend_pid() as pid')).rows[0].pid);
    const blockedPid = Number((await waiting.raw('select pg_backend_pid() as pid')).rows[0].pid);
    await holder('workspace_machine_operations').where({ id: operationId }).forUpdate().first('id');
    const expiry = new Date(new Date((await f.first.raw('select clock_timestamp() as now')).rows[0].now).getTime() + 2000);
    await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId }).update({ expiresAt: expiry });
    observed = assert.rejects(pendingRaceAction(f, waiting, mode), /connection expired|connection authority is unavailable/)
      .then(() => ({ ok: true }), error => ({ ok: false, error }));
    const blockers = await observeBlocker(f.first, blockedPid, holderPid);
    f.locks.push({ holderPid, blockedPid, blockers });
    await observeExpired(f.first, expiry);
    await holder.commit();
    const result = await observed;
    if (!result.ok) throw result.error;
    assert.equal(await f.first(held).first(), undefined);
  } catch (error) { failures.push(error); }
  finally {
    for (const transaction of owned) {
      try { if (!transaction.isCompleted()) await transaction.rollback(); } catch (error) { failures.push(error); }
    }
    if (observed) {
      const result = await observed;
      if (!result.ok && !failures.includes(result.error)) failures.push(result.error);
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Legacy capture expiry race retained failure');
}

async function observeBlocker(observer: Knex, blockedPid: number, holderPid: number): Promise<number[]> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const blockers: number[] = (await observer.raw('select pg_blocking_pids(?) as blockers', [blockedPid])).rows[0].blockers;
    if (blockers.includes(holderPid)) return blockers;
    await delay(25);
  }
  throw new Error('Specific legacy capture operation-row blocker not observed');
}

async function observeExpired(observer: Knex, expiry: Date): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const now = new Date((await observer.raw('select clock_timestamp() as now')).rows[0].now).getTime();
    if (now >= expiry.getTime()) return;
    await delay(25);
  }
  throw new Error('Actual database connection expiry not observed');
}
