import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Knex } from 'knex';
import { machineCapacityPolicyDigest, machineCapacitySpecDigest, type MachineCapacityPolicy, type MachineOperation } from '@gaia-framework/workspace-machine-protocol';
import { MachineCapacityClosedFixture } from '../support/MachineCapacityClosedFixture.js';
import { finishClosedCapacityTransactions } from '../support/MachineCapacityClosedFixtureWait.js';
import { KnexMachineConnectionRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/connections/KnexMachineConnectionRepository.js';
import { KnexMachineCapacityRegistrationRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineCapacityRegistrationRepository.js';
import { PendingMachineCapacityApprovalSchema } from '../../../../../src/modules/workspaces/domain/models/machines/MachineCapacityRegistration.js';
import { up as registrations } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000300_add_pending_machine_capacity_registration.js';

const enabled = process.env.GAIA_RUN_MACHINE_CAPACITY_CLOSED_PG === 'true';

describe('PostgreSQL current machine dispatch fences (activation remains closed)', () => {
  let fixture: MachineCapacityClosedFixture | undefined;
  beforeEach(async function() {
    this.timeout(30_000);
    if (!enabled) {
      this.skip();
      return;
    }
    const url = process.env.GAIA_MACHINE_CAPACITY_POSTGRES_URL, root = process.env.GAIA_MACHINE_CAPACITY_PROOF_ROOT;
    assert(url && root, 'Explicit reviewed fresh local PostgreSQL and retained proof root required');
    fixture = new MachineCapacityClosedFixture(url);
    await fixture.start(root);
  });
  afterEach(async function() {
    if (fixture) await fixture.retain(this.currentTest?.title ?? 'unknown', this.currentTest?.state ?? 'unknown');
    fixture = undefined;
  });
  const current = () => {
    assert(fixture);
    return fixture;
  };

  it('serializes intent dispatch with a competing real connection-head replacement on another pool', async function() {
    this.timeout(20_000);
    await dispatchRace(current(), 'replacement');
  });
  it('refuses delayed ensure after an atomic approved pending policy without blocking stop or refunding capacity', async function() {
    this.timeout(20_000);
    await dispatchRace(current(), 'pending-policy');
  });
  it('rechecks credential expiry after waiting on a real workspace row lock before returning private authority', async function() {
    this.timeout(20_000);
    await dispatchRace(current(), 'expiry');
  });
});

type Race = 'replacement' | 'pending-policy' | 'expiry';
async function dispatchRace(f: MachineCapacityClosedFixture, kind: Race): Promise<void> {
  const { operation, expiry } = await prepareRace(f, kind);
  const transactions: Knex.Transaction[] = [], failures: unknown[] = [];
  let observed: Promise<{ ok: true } | { ok: false; error: unknown }> | undefined;
  try {
    const holder = await f.first.transaction();
    transactions.push(holder);
    const waiting = await f.second.transaction();
    transactions.push(waiting);
    await waiting.raw("SET LOCAL statement_timeout = '12s'");
    const holderPid = Number((await holder.raw('select pg_backend_pid() as pid')).rows[0].pid);
    const blockedPid = Number((await waiting.raw('select pg_backend_pid() as pid')).rows[0].pid);
    assert.notEqual(holderPid, blockedPid);
    await lockRaceHolder(f, holder, kind);
    const work = f.repository(waiting).findForCurrentDispatch(operation.id, { machine: f.machine, connection: f.connection });
    observed = assert.rejects(work, kind === 'pending-policy' ? /prerequisites are closed/ : /authority is unavailable/)
      .then(() => ({ ok: true as const }), error => ({ ok: false as const, error }));
    const blockers = await observeBlocker(f.first, blockedPid, holderPid);
    f.locks.push({ holderPid, blockedPid, blockers });
    await changeRaceAuthority(f, holder, kind, operation, expiry);
    await holder.commit();
    const outcome = await observed;
    if (!outcome.ok) throw outcome.error;
    await assertRetainedDispatch(f, operation, kind);
  } catch (error) { failures.push(error); }
  finally { await finishClosedCapacityTransactions(transactions, observed, failures); }
}

type Ensure = Extract<MachineOperation, { kind: 'workspace.ensure' }>;
async function prepareRace(f: MachineCapacityClosedFixture, kind: Race): Promise<{ operation: Ensure; expiry: Date }> {
  const operation = f.operation();
  assert(operation.kind === 'workspace.ensure');
  await f.repository().accept(operation, f.lease, 'gcm1.SYNTHETIC_NOT_DECRYPTED');
  if (kind === 'pending-policy') await registrations(f.first);
  const expiry = new Date(Date.now() + 5000);
  if (kind === 'expiry') await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId }).update({ expiresAt: expiry });
  return { operation, expiry };
}

async function lockRaceHolder(f: MachineCapacityClosedFixture, holder: Knex.Transaction, kind: Race): Promise<void> {
  if (kind === 'expiry') await holder('workspace_runs').where({ id: f.workspaceId }).forUpdate().first('id');
  else await holder('workspace_computers').where({ id: f.computerId }).forUpdate().first('id');
}

async function changeRaceAuthority(f: MachineCapacityClosedFixture, holder: Knex.Transaction,
  kind: Race, operation: Ensure, expiry: Date): Promise<void> {
  if (kind === 'replacement') await new KnexMachineConnectionRepository(holder).claim(f.machine, randomUUID(), new Date(Date.now() + 120_000));
  else if (kind === 'pending-policy') await approvePending(f, holder, operation.spec);
  else await delay(Math.max(0, expiry.getTime() - Date.now() + 50));
}

async function assertRetainedDispatch(f: MachineCapacityClosedFixture, operation: Ensure, kind: Race): Promise<void> {
  assert.equal((await f.first('workspace_machine_operations').where({ id: operation.id }).first('state')).state, 'prepared');
  assert.equal(Number((await f.first('workspace_machine_capacity_reservations').count({ count: '*' }).first())?.count), 0);
  if (kind === 'pending-policy') {
    const stop = f.operation('workspace.stop');
    await f.repository().accept(stop, f.lease);
    assert.equal((await f.repository().findForCurrentDispatch(stop.id, { machine: f.machine, connection: f.connection }))?.operation.id, stop.id);
    assert.equal((await f.first('workspace_machine_capacity_registrations').where({ computerId: f.computerId }).first('phase')).phase, 'pending');
    assert.equal(await f.first('workspace_machine_capacity_state').where({ computerId: f.computerId }).first(), undefined);
  }
}

async function approvePending(f: MachineCapacityClosedFixture, transaction: Knex.Transaction,
  spec: Parameters<typeof machineCapacitySpecDigest>[0]): Promise<void> {
  const policy: MachineCapacityPolicy = {
    version: 1, id: f.policyId, revision: 1, assignment: f.owner(),
    configDigest: 'b'.repeat(64), total: { cpuMillis: 2000, memoryBytes: 1_073_741_824 },
    placement: { profileId: 'fixture', profileRevision: 'one' }, approvedSpecDigest: machineCapacitySpecDigest(spec)
  };
  const approval = PendingMachineCapacityApprovalSchema.parse({
    version: 1, kind: 'owner-approved-pending-capacity-policy',
    approvedBy: f.machine.userId, computerRevision: 0, provider: 'docker', policy, policyDigest: machineCapacityPolicyDigest(policy)
  });
  await new KnexMachineCapacityRegistrationRepository(transaction).registerPending(approval);
}

async function observeBlocker(observer: Knex, blockedPid: number, holderPid: number): Promise<number[]> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const blockers: number[] = (await observer.raw('select pg_blocking_pids(?) as blockers', [blockedPid])).rows[0].blockers;
    if (blockers.includes(holderPid)) return blockers;
    await delay(25);
  }
  throw new Error('Specific current-dispatch row blocker was not observed');
}
