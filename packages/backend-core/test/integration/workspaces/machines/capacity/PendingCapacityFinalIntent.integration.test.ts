import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Knex } from 'knex';
import { machineCapacitySpecDigest, machineCapacityPolicyDigest } from '@gaia-framework/workspace-machine-protocol';
import { MachineCapacityClosedFixture } from '../support/MachineCapacityClosedFixture.js';
import { KnexPendingMachineCapacityIntentRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexPendingMachineCapacityIntentRepository.js';
import { KnexMachineCapacityRegistrationRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineCapacityRegistrationRepository.js';
import { AesWorkspaceMachineAuthorityProtector } from '../../../../../src/modules/workspaces/infrastructure/security/machines/AesWorkspaceMachineAuthorityProtector.js';
import type { PendingCapacityEnsureDraft } from '../../../../../src/modules/workspaces/domain/models/machines/PendingMachineCapacityIntent.js';
import { up as pendingRegistration } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000300_add_pending_machine_capacity_registration.js';
import { up as preparedIntents, down as removePreparedIntents } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261027000100_add_prepared_capacity_final_intents.js';

const enabled = process.env.GAIA_RUN_MACHINE_CAPACITY_FINAL_INTENT_PG === 'true';
const operations = 'workspace_machine_operations', holds = 'workspace_machine_capacity_reservations';
describe('PostgreSQL prepared final v2 intent and conservative reservation', () => {
  let fixture: MachineCapacityClosedFixture | undefined;
  const protector = new AesWorkspaceMachineAuthorityProtector(Buffer.alloc(32, 9));
  beforeEach(async function() {
    this.timeout(30000);
    if (!enabled) {
      this.skip();
      return;
    }
    const url = process.env.GAIA_MACHINE_CAPACITY_FINAL_INTENT_POSTGRES_URL;
    const directory = process.env.GAIA_MACHINE_CAPACITY_FINAL_INTENT_PROOF_ROOT;
    assert(url && directory, 'Explicit new isolated final-intent PostgreSQL fixture required');
    fixture = new MachineCapacityClosedFixture(url);
    await fixture.start(directory);
    await pendingRegistration(fixture.first);
    await preparedIntents(fixture.first);
    const operation = fixture.operation();
    assert(operation.kind === 'workspace.ensure');
    await new KnexMachineCapacityRegistrationRepository(fixture.first).registerPending({
      version: 1,
      kind: 'owner-approved-pending-capacity-policy', approvedBy: fixture.machine.userId, computerRevision: 0, provider: 'docker',
      policy: {
        version: 1, id: fixture.policyId, revision: 1, assignment: fixture.owner(), configDigest: 'c'.repeat(64),
        total: { cpuMillis: 2000, memoryBytes: 1073741824 }, placement: { profileId: 'fixture', profileRevision: 'one' },
        approvedSpecDigest: machineCapacitySpecDigest(operation.spec)
      }, policyDigest: policyDigest(fixture)
    });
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
  function repository(database: Knex = current().first) { return new KnexPendingMachineCapacityIntentRepository(database, protector); }
  function draft(f = current()): PendingCapacityEnsureDraft {
    const operation = f.operation();
    assert(operation.kind === 'workspace.ensure');
    return {
      operationId: operation.id, computerId: f.computerId, workspaceId: f.workspaceId, userId: f.machine.userId,
      workspaceGeneration: 1, profileId: 'fixture', profileRevision: 'one', spec: operation.spec, lease: f.lease,
      authority: {
        workspaceId: f.workspaceId, generation: 1, token: 'synthetic-callback-token', refreshToken: 'synthetic-refresh-token',
        expiresAt: '2035-01-01T00:00:00.000Z', httpUrl: 'https://synthetic.invalid', websocketUrl: 'wss://synthetic.invalid'
      }
    };
  }
  function policyDigest(f: MachineCapacityClosedFixture) {
    const operation = f.operation();
    assert(operation.kind === 'workspace.ensure');
    return machineCapacityPolicyDigest({
      version: 1, id: f.policyId, revision: 1, assignment: f.owner(), configDigest: 'c'.repeat(64),
      total: { cpuMillis: 2000, memoryBytes: 1073741824 }, placement: { profileId: 'fixture', profileRevision: 'one' },
      approvedSpecDigest: machineCapacitySpecDigest(operation.spec)
    });
  }

  it('commits one hold with its exact final gcm2 intent and remains unadmitted without state or watermark', async () => {
    const f = current(), request = draft(), saved = await repository().preparePendingEnsure(request);
    assert(saved);
    const intent = await f.second(operations).where({ id: saved.operation.id }).first();
    const hold = await f.second(holds).where({ id: saved.operation.reservation.id }).first();
    assert.equal(intent.capacityReservationId, hold.id);
    assert.equal(hold.ensureOperationId, intent.id);
    assert.equal(hold.requestDigest, saved.operation.requestDigest);
    assert.equal(hold.accounting, 'held');
    assert.deepEqual(protector.openCapacityEnsure(intent.protectedAuthority, saved.operation), request.authority);
    assert.equal(intent.state, 'prepared');
    assert.equal(intent.capacityDispatchAuthority, null);
    assert.equal(saved.admission, 'closed-prerequisites');
    assert.equal(saved.activation, 'unavailable');
    assert.equal(await f.first('workspace_machine_capacity_state').first(), undefined);
    await assert.rejects(f.repository().findForCurrentDispatch(intent.id, { machine: f.machine, connection: f.connection }), /requires protected reconciliation/);
  });
  it('rolls back the reservation when final immutable intent insertion fails', async () => {
    const f = current();
    await f.first.schema.alterTable(operations, table => table.check('"operationVersion" <> 2', {}, 'synthetic_final_insert_refusal'));
    await assert.rejects(repository().preparePendingEnsure(draft()), /synthetic_final_insert_refusal/);
    assert.equal(await f.second(holds).first(), undefined);
    assert.equal(await f.second(operations).first(), undefined);
  });
  it('rolls back all charges if encryption of the final request fails', async () => {
    const f = current();
    const broken = { sealCapacityEnsure: () => { throw new Error('synthetic encryption refused'); }, openCapacityEnsure: protector.openCapacityEnsure.bind(protector) };
    await assert.rejects(new KnexPendingMachineCapacityIntentRepository(f.first, broken).preparePendingEnsure(draft()), /synthetic encryption refused/);
    assert.equal(await f.second(holds).first(), undefined);
    assert.equal(await f.second(operations).first(), undefined);
  });
  it('two pools reoffer the same writer using the original hold intent and ciphertext without duplicate charges', async () => {
    const f = current(), request = draft();
    const [left, right] = await Promise.all([repository(f.first).preparePendingEnsure(request),
    repository(f.second).preparePendingEnsure({ ...request, operationId: randomUUID() })]);
    assert(left && right);
    assert.equal(left.operation.id, right.operation.id);
    assert.equal(Number((await f.first(holds).count({ count: '*' }).first())?.count), 1);
    assert.equal(Number((await f.first(operations).count({ count: '*' }).first())?.count), 1);
  });
  it('two pools serialize different workspaces at TOTAL and retain every prior generation charge', async () => {
    const f = current();
    await f.first(holds).insert(f.hold(9));
    const request = draft(), other = await additionalWorkspace(f, request);
    const outcomes = await Promise.allSettled([repository(f.first).preparePendingEnsure(request), repository(f.second).preparePendingEnsure(other)]);
    assert.equal(outcomes.filter(v => v.status === 'fulfilled').length, 1);
    assert.equal(outcomes.filter(v => v.status === 'rejected').length, 1);
    assert.equal(Number((await f.first(holds).where({ accounting: 'held' }).count({ count: '*' }).first())?.count), 2);
    assert.equal((await f.first(holds).where({ writerGeneration: 9 }).first()).accounting, 'held');
  });
  it('refuses changed approved spec before creating a hold or final intent', async () => {
    const f = current(), request = draft();
    request.spec = { ...request.spec, cpuMillis: 1100 };
    await assert.rejects(repository().preparePendingEnsure(request));
    assert.equal(await f.first(holds).first(), undefined);
    assert.equal(await f.first(operations).first(), undefined);
  });
  it('refuses changed saved Computer revision instead of adopting a previous approval', async () => {
    const f = current();
    await f.first('workspace_computers').where({ id: f.computerId }).update({ revision: 1 });
    await assert.rejects(repository().preparePendingEnsure(draft()));
    assert.equal(await f.first(holds).first(), undefined);
    assert.equal(await f.first(operations).first(), undefined);
  });
  it('refuses a foreign owner or profile revision without charging capacity', async () => {
    const f = current(), request = draft();
    await assert.rejects(repository().preparePendingEnsure({ ...request, userId: 'other-owner' }));
    await assert.rejects(repository().preparePendingEnsure({ ...request, profileRevision: 'other-revision' }));
    assert.equal(await f.first(holds).first(), undefined);
    assert.equal(await f.first(operations).first(), undefined);
  });
  it('cannot replace the original encrypted authority on an otherwise idempotent reoffer', async () => {
    const f = current(), request = draft(), saved = await repository().preparePendingEnsure(request);
    assert(saved);
    const original = await f.first(operations).where({ id: saved.operation.id }).first('protectedAuthority');
    await assert.rejects(repository(f.second).preparePendingEnsure({ ...request, authority: { ...request.authority, token: 'different-synthetic-token' } }), /authority conflicts/);
    assert.deepEqual(await f.first(operations).where({ id: saved.operation.id }).first('protectedAuthority'), original);
  });
  it('reoffers pending approval after a prepared v2 row without treating it as an uncharged legacy source', async () => {
    const f = current(), saved = await repository().preparePendingEnsure(draft());
    assert(saved);
    const offered = await new KnexMachineCapacityRegistrationRepository(f.second).preparePendingHandoff(f.machine, f.connection);
    assert(offered);
    assert.equal(offered.registrationId, f.policyId);
    assert.equal(Number((await f.first(holds).count({ count: '*' }).first())?.count), 1);
    assert.equal(await f.first('workspace_machine_capacity_state').first(), undefined);
  });
  it('captures the exact request and authority before waiting for the Computer owner lock', async function() {
    this.timeout(15000);
    const f = current(), request = draft(), original = structuredClone(request);
    const blocker = await f.first.transaction();
    let observed: Promise<{ ok: true; value: Awaited<ReturnType<KnexPendingMachineCapacityIntentRepository['preparePendingEnsure']>> }
      | { ok: false; error: unknown }> | undefined;
    try {
      await blocker('workspace_computers').where({ id: f.computerId }).forUpdate().first();
      const holder = Number((await blocker.raw('select pg_backend_pid() as pid')).rows[0].pid);
      observed = repository(f.second).preparePendingEnsure(request).then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));
      await Promise.race([waitBlocked(f.first, holder), observed.then(() => { throw new Error('Admission settled before the intended lock wait'); })]);
      request.authority.token = 'replaced-synthetic-token';
      request.spec.cpuMillis = 1100;
      request.userId = 'foreign-owner';
      await blocker.rollback();
      const result = await observed;
      if (!result.ok) throw result.error;
      assert(result.value);
      const row = await f.first(operations).where({ id: result.value.operation.id }).first();
      assert.deepEqual(protector.openCapacityEnsure(row.protectedAuthority, result.value.operation), original.authority);
      assert.equal(result.value.operation.spec.cpuMillis, original.spec.cpuMillis);
    } finally {
      try { if (!blocker.isCompleted()) await blocker.rollback(); }
      finally { if (observed) await observed; }
    }
  });
  it('database clock after a workspace lock wait refuses an expired current connection and rolls back', async function() {
    this.timeout(15000);
    const f = current();
    await f.first('workspace_machine_connections').where({ connectionId: f.connection.connectionId }).update({ expiresAt: new Date(Date.now() + 1500) });
    const blocker = await f.first.transaction();
    let observed: Promise<{ ok: true } | { ok: false; error: unknown }> | undefined;
    try {
      await blocker('workspace_runs').where({ id: f.workspaceId }).forUpdate().first();
      const holder = Number((await blocker.raw('select pg_backend_pid() as pid')).rows[0].pid);
      observed = repository(f.second).preparePendingEnsure(draft()).then(() => ({ ok: true as const }), error => ({ ok: false as const, error }));
      await Promise.race([waitBlocked(f.first, holder), observed.then(() => { throw new Error('Admission settled before the intended lock wait'); })]);
      await delay(1600);
      await blocker.rollback();
      const result = await observed;
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(String(result.error), /expired|connection authority/);
      assert.equal(await f.first(holds).first(), undefined);
      assert.equal(await f.first(operations).first(), undefined);
    } finally {
      try { if (!blocker.isCompleted()) await blocker.rollback(); }
      finally { if (observed) await observed; }
    }
  });
  it('SQL refuses a prepared hold without its final intent and refuses promotion or refund of a committed pair', async () => {
    const f = current(), request = draft(), saved = await repository().preparePendingEnsure(request);
    assert(saved);
    await assert.rejects(f.first(operations).where({ id: saved.operation.id }).update({ state: 'accepted' }), /prepared|immutable/i);
    await assert.rejects(f.first(holds).where({ id: saved.operation.reservation.id }).update({ accounting: 'released' }), /immutable/);
    const original = await f.first(holds).where({ id: saved.operation.reservation.id }).first();
    await assert.rejects(f.first(holds).insert({
      ...original, id: randomUUID(), workspaceId: (await additionalWorkspace(f, request)).workspaceId,
      ensureOperationId: randomUUID()
    }), /final immutable intent/);
  });
  it('refuses downgrade with retained final intent and leaves all immutable history intact', async () => {
    const f = current(), saved = await repository().preparePendingEnsure(draft());
    assert(saved);
    await assert.rejects(removePreparedIntents(f.first), /persisted final capacity intent/);
    assert.equal((await f.first(operations).where({ id: saved.operation.id }).first()).operationVersion, 2);
  });
});

async function additionalWorkspace(f: MachineCapacityClosedFixture, original: PendingCapacityEnsureDraft): Promise<PendingCapacityEnsureDraft> {
  const workspaceId = randomUUID(), lease = { workspaceId, owner: randomUUID(), generation: 1 };
  await f.first('workspace_runs').insert({
    id: workspaceId, computerId: f.computerId, userId: f.machine.userId, durable: true,
    generation: 1, status: 'starting', runnerProvider: 'docker', runnerImage: original.spec.supervisorImage,
    lifecycleLeaseOwner: lease.owner, lifecycleLeaseExpiresAt: new Date(Date.now() + 120000)
  });
  return { ...original, operationId: randomUUID(), workspaceId, lease, authority: { ...original.authority, workspaceId } };
}

async function waitBlocked(database: Knex, holder: number): Promise<void> {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const rows = (await database.raw('select pid from pg_stat_activity where ? = ANY(pg_blocking_pids(pid))', [holder])).rows;
    if (rows.length > 0) return;
    await delay(20);
  }
  throw new Error('Expected final intent transaction did not enter the owned lock wait');
}
