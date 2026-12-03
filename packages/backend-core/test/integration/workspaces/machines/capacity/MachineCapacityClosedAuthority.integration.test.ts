import 'reflect-metadata';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { Knex } from 'knex';
import { MachineCapacityClosedFixture } from '../support/MachineCapacityClosedFixture.js';
import { observeClosedCapacityRefusal, finishClosedCapacityTransactions } from '../support/MachineCapacityClosedFixtureWait.js';
import { down } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000100_add_machine_capacity_authority.js';
import { capacityAccounting } from '../../../../../src/modules/workspaces/domain/models/machines/MachineCapacityAuthority.js';

const enabled = process.env.GAIA_RUN_MACHINE_CAPACITY_CLOSED_PG === 'true';

describe('PostgreSQL closed machine capacity authority (not active admission)', () => {
  let fixture: MachineCapacityClosedFixture | undefined;
  beforeEach(async function() {
    this.timeout(30_000);
    if (!enabled) {
      this.skip();
      return;
    } // NOT QUALIFIED; no SQLite stand-in for all-writer SQL fencing.
    const url = process.env.GAIA_MACHINE_CAPACITY_POSTGRES_URL, proofRoot = process.env.GAIA_MACHINE_CAPACITY_PROOF_ROOT;
    assert(url && proofRoot, 'Explicit reviewed local PostgreSQL/proof root required');
    fixture = new MachineCapacityClosedFixture(url);
    await fixture.start(proofRoot);
  });
  afterEach(async function() {
    if (fixture) await fixture.retain(this.currentTest?.title ?? 'unknown', this.currentTest?.state ?? 'unknown');
    fixture = undefined;
  });
  const current = () => {
    assert(fixture);
    return fixture;
  };

  it('preserves repository acceptance and dispatch for an ordinary legacy Computer without capacity authority', async () => {
    const f = current(), operation = f.operation();
    await f.repository().accept(operation, f.lease, 'gcm1.SYNTHETIC_NOT_DECRYPTED');
    assert.equal((await f.repository().findForDispatch(operation.id, f.machine.id))?.operation.requestDigest, operation.requestDigest);
    assert.equal((await f.first('workspace_machine_operations').where({ id: operation.id }).first('operationVersion')).operationVersion, 1);
  });
  it('refuses actual repository accept and delayed dispatch after a policy-only closure', async () => {
    const f = current(), accepted = f.operation();
    await f.repository().accept(accepted, f.lease, 'gcm1.SYNTHETIC_NOT_DECRYPTED');
    await f.insertPolicy();
    await assert.rejects(f.repository().accept(f.operation(), f.lease, 'gcm1.SYNTHETIC_NOT_DECRYPTED'), /prerequisites are closed/);
    await assert.rejects(f.repository().findForDispatch(accepted.id, f.machine.id), /prerequisites are closed/);
    assert.equal((await f.first('workspace_machine_operations').where({ id: accepted.id }).first('state')).state, 'prepared');
  });
  for (const phase of ['pending', 'armed', 'active', 'closed']) {
    it(`keeps ${phase} state unavailable rather than interpreting a phase label as admission`, async () => {
      const f = current();
      await f.insertPolicy();
      await f.insertState(phase);
      await assert.rejects(f.repository().accept(f.operation(), f.lease, 'gcm1.SYNTHETIC_NOT_DECRYPTED'), /prerequisites are closed/);
      await assert.rejects(async () => f.first('workspace_machine_operations').insert(f.rawOperation(f.operation())), /prerequisites are closed/);
    });
  }
  it('blocks direct older-writer insert and changed executable intent, but retains an unchanged old observation', async () => {
    const f = current(), operation = f.operation();
    await f.repository().accept(operation, f.lease, 'gcm1.SYNTHETIC_NOT_DECRYPTED');
    await f.insertPolicy();
    await assert.rejects(async () => f.second('workspace_machine_operations').insert(f.rawOperation(f.operation())), /prerequisites are closed/);
    await assert.rejects(async () => f.second('workspace_machine_operations').where({ id: operation.id }).update({ protectedAuthority: 'gcm1.changed' }), /prerequisites are closed/);
    await f.repository().observe(f.machine, { operationId: operation.id, requestDigest: operation.requestDigest, state: 'outcome_unknown' }, f.connection);
    assert.equal((await f.first('workspace_machine_operations').where({ id: operation.id }).first('state')).state, 'outcome_unknown');
  });
  it('rejects raw SQL operation/column binding aliases before treating a different Computer as legacy', async () => {
    const f = current(), operation = f.operation(), row = f.rawOperation(operation);
    row.operation = JSON.stringify({ ...operation, binding: { ...operation.binding, computerId: '00000000-0000-4000-8000-000000000001' } });
    await assert.rejects(async () => f.second('workspace_machine_operations').insert(row), /SQL binding differs/);
  });
  it('preserves real stop and late stop observation without changing any held generation', async () => {
    const f = current();
    await f.insertPolicy();
    const hold = f.hold(1);
    await f.first('workspace_machine_capacity_reservations').insert(hold);
    const operation = f.operation('workspace.stop');
    await f.repository().accept(operation, f.lease);
    await f.first('workspace_runs').where({ id: f.workspaceId }).update({ generation: 2, lifecycleLeaseOwner: null });
    assert.equal((await f.repository().observe(f.machine,
      { operationId: operation.id, requestDigest: operation.requestDigest, state: 'stopped' }, f.connection)).state, 'stopped');
    const after = await f.first('workspace_machine_capacity_reservations').where({ id: hold.id }).first();
    assert.equal(after.accounting, 'held');
    assert.equal(after.retirementProof, null);
    assert.equal(after.releasedAt, null);
  });
  it('retains and charges multiple generations across policy revisions, assignments and epochs rather than filtering current history', async () => {
    const f = current();
    await f.insertPolicy();
    await f.insertPolicy(f.first, 2);
    const historicalMachine = {
      ...f.machine, id: '00000000-0000-4000-8000-000000000003', assignmentGeneration: 2,
      publicKey: 'SYNTHETIC_HISTORICAL_MACHINE', status: 'revoked'
    };
    await f.first('workspace_execution_machines').insert(historicalMachine);
    await f.first('workspace_machine_capacity_reservations').insert([f.hold(1),
    { ...f.hold(2, 2), machineId: historicalMachine.id, assignmentGeneration: 2 }]);
    const row = await f.first('workspace_machine_capacity_reservations').where({ computerId: f.computerId, accounting: 'held' })
      .count({ heldGenerations: '*' }).sum({ cpuMillis: 'cpuMillis', memoryBytes: 'memoryBytes' }).first();
    assert(row);
    assert.deepEqual(capacityAccounting({ heldGenerations: row.heldGenerations, cpuMillis: row.cpuMillis, memoryBytes: row.memoryBytes }),
      { heldGenerations: 2n, cpuMillis: 2000n, memoryBytes: 1073741824n });
    await f.first('workspace_execution_machines').where({ id: f.machine.id }).update({ credentialEpoch: 2 });
    await assert.rejects(f.repository().accept(f.operation(), f.lease, 'gcm1.SYNTHETIC_NOT_DECRYPTED'), /prerequisites are closed/);
  });
  it('cannot recycle a writer identity or erase/amend authority, including released-looking history', async () => {
    const f = current();
    await f.insertPolicy();
    await f.insertState();
    const hold = f.hold(1);
    await f.first('workspace_machine_capacity_reservations').insert(hold);
    await assert.rejects(async () => f.second('workspace_machine_capacity_reservations').insert({ ...hold, id: '00000000-0000-4000-8000-000000000002' }), /unique/);
    await assert.rejects(async () => f.second('workspace_machine_capacity_reservations').where({ id: hold.id }).update({ accounting: 'released' }), /immutable/);
    await assert.rejects(async () => f.second('workspace_machine_capacity_reservations').where({ id: hold.id }).delete(), /immutable/);
    // Include the referencing table so PostgreSQL reaches the reservations TRUNCATE trigger.
    // Always roll back, even if a regressed trigger lets TRUNCATE succeed before assert.rejects fails.
    const truncate = await f.second.transaction();
    try {
      await assert.rejects(async () => truncate.raw('TRUNCATE workspace_machine_operations, workspace_machine_capacity_reservations'), /immutable/);
    } finally { await truncate.rollback(); }
    await assert.rejects(async () => f.second('workspace_machine_capacity_state').where({ computerId: f.computerId }).update({ phase: 'active' }), /immutable/);
    await assert.rejects(async () => f.second('workspace_machine_capacity_state').where({ computerId: f.computerId }).delete(), /immutable/);
    await assert.rejects(async () => f.second('workspace_machine_capacity_policies').where({ id: f.policyId }).delete(), /immutable/);
    await assert.rejects(down(f.first), /persisted machine capacity authority/);
  });
  it('rejects v2 SQL intent without a versioned protector, transport and actual host retirement owner', async () => {
    const f = current(), operation = f.operation(), row = f.rawOperation(operation);
    row.operation = JSON.stringify({ ...operation, version: 2 });
    await assert.rejects(async () => f.second('workspace_machine_operations').insert(row), /v2 SQL authority is unavailable/);
    await assert.rejects(f.repository().accept({ ...operation, version: 2 } as unknown as typeof operation, f.lease, 'gcm1.SYNTHETIC_NOT_DECRYPTED'));
  });
  it('serializes the actual repository against a separate pool publishing closed authority under the same Computer mutex', async function() {
    this.timeout(20_000);
    await concurrentClosure(current(), false);
  });
  it('serializes the actual direct old-writer trigger against closed authority with specific PostgreSQL blocker evidence', async function() {
    this.timeout(20_000);
    await concurrentClosure(current(), true);
  });
});

async function concurrentClosure(f: MachineCapacityClosedFixture, oldWriter: boolean): Promise<void> {
  const transactions: Knex.Transaction[] = [], failures: unknown[] = [];
  let expectedRefusal: ReturnType<typeof observeClosedCapacityRefusal> | undefined;
  try {
    const holder = await f.first.transaction();
    transactions.push(holder);
    const waiting = await f.second.transaction();
    transactions.push(waiting);
    await waiting.raw("SET LOCAL statement_timeout = '12s'");
    const holderPid = Number((await holder.raw('select pg_backend_pid() as pid')).rows[0].pid);
    const blockedPid = Number((await waiting.raw('select pg_backend_pid() as pid')).rows[0].pid);
    assert.notEqual(holderPid, blockedPid);
    await holder('workspace_computers').where({ id: f.computerId }).forUpdate().first('id');
    const operation = f.operation();
    const work = (async () => oldWriter ? await waiting('workspace_machine_operations').insert(f.rawOperation(operation))
      : await f.repository(waiting).accept(operation, f.lease, 'gcm1.SYNTHETIC_NOT_DECRYPTED'))();
    expectedRefusal = observeClosedCapacityRefusal(work);
    const blockers = await observeBlocker(f.first, blockedPid, holderPid);
    f.locks.push({ holderPid, blockedPid, blockers });
    await f.insertPolicy(holder);
    await holder.commit();
    const refusal = await expectedRefusal;
    if (!refusal.ok) throw refusal.error;
    assert.equal(Number((await f.first('workspace_machine_operations').count({ count: '*' }).first())?.count), 0);
  } catch (error) { failures.push(error); }
  finally { await finishClosedCapacityTransactions(transactions, expectedRefusal, failures); }
}

async function observeBlocker(observer: Knex, blockedPid: number, holderPid: number): Promise<number[]> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const blockers: number[] = (await observer.raw('select pg_blocking_pids(?) as blockers', [blockedPid])).rows[0].blockers;
    if (blockers.includes(holderPid)) return blockers;
    await delay(25);
  }
  throw new Error('Specific capacity Computer row blocker was not observed');
}
