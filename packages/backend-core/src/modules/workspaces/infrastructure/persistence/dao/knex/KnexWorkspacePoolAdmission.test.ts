import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import type { WorkspacePoolAdmission, WorkspacePoolDecision } from '../../../../domain/ports/repositories/DurableWorkspaceRepository.js';
import { up, down } from '../../db/knex/migrations/workspace_runs/20261127000100_add_workspace_pool_admission.js';
import { admitToPool, confirmPoolStorage, issuePoolRunner, releasePoolAdmission } from './KnexWorkspacePoolAdmission.js';

const pgUrl = process.env.GAIA_POOL_TEST_POSTGRES_URL;
for (const engine of ['better-sqlite3', ...(pgUrl ? ['pg'] : [])]) {
  describe('Workspace pool admission on ' + engine, () => {
    let db: Knex;
    let pgAdmin: Knex | undefined;
    let schema: string;

    beforeEach(async () => {
      if (engine === 'pg') {
        pgAdmin = createKnex({ client: 'pg', connection: pgUrl });
        schema = 'workspace_pool_test_' + randomUUID().replaceAll('-', '');
        await pgAdmin.schema.createSchema(schema);
        db = createKnex({ client: 'pg', connection: pgUrl, searchPath: [schema], pool: { min: 0, max: 8 } });
      } else {
        db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
      }
      await db.schema.createTable('runs', table => {
        table.uuid('id').primary();
        for (const key of ['userId', 'conversationId', 'status']) table.string(key);
        table.timestamp('cancelRequestedAt');
      });
      await db.schema.createTable('workspace_computers', table => {
        table.string('id').primary();
        table.string('userId');
        table.string('status');
        table.json('placement');
      });
      await db.schema.createTable('workspace_runs', table => {
        table.uuid('id').primary();
        table.uuid('parentRunId');
        for (const key of ['conversationId', 'lifecycleLeaseOwner', 'userId', 'runnerProvider', 'status', 'computerId', 'runnerId', 'lastError', 'renewalTokenHash']) table.string(key);
        table.boolean('durable');
        table.integer('generation');
        table.timestamp('lifecycleLeaseExpiresAt');
        table.timestamp('lastActivityAt');
        table.timestamp('finishedAt');
      });
      await up(db);
    });

    afterEach(async () => {
      await db.destroy();
      if (pgAdmin) {
        await pgAdmin.schema.dropSchema(schema, true);
        await pgAdmin.destroy();
      }
    });

    async function request(userId: string, sibling?: WorkspacePoolAdmission): Promise<WorkspacePoolAdmission> {
      const workspaceId = randomUUID();
      const leaseOwner = randomUUID();
      const { parentRunId, conversationId } = sibling
        ? await db('workspace_runs').where({ id: sibling.workspaceId, userId }).first('parentRunId', 'conversationId')
        : { parentRunId: randomUUID(), conversationId: randomUUID() };
      if (!sibling) await db('runs').insert({ id: parentRunId, userId, conversationId, status: 'running' });
      await db('workspace_runs').insert({
        id: workspaceId, parentRunId, conversationId, userId, durable: true, runnerProvider: 'kubernetes',
        lifecycleLeaseOwner: leaseOwner, lifecycleLeaseExpiresAt: new Date(Date.now() + 60_000), generation: 0, status: 'starting'
      });

      return {
        poolId: 'a'.repeat(64), currentGeneration: 0, leaseOwner, workspaceId, userId,
        limits: { maxActive: 2, maxActivePerOwner: 1, maxQueued: 3, maxQueuedPerOwner: 2 }
      };
    }

    async function release(request: WorkspacePoolAdmission, runnerId: string | null) {
      await db.transaction(async tx => {
        await tx('workspace_runs').where({ id: request.workspaceId }).update({ status: 'retained', runnerId });
        await releasePoolAdmission(tx, request.workspaceId, runnerId === null);
      });
    }

    it('never oversubscribes racing admissions and confirms storage once per retained workspace', async () => {
      const requests = await Promise.all(Array.from({ length: 5 }, () => request('owner')));
      const decisions = await Promise.all(requests.map(item => admitToPool(db, item)));
      assert.equal(decisions.filter(result => result.state === 'admitted').length, 1);
      assert.equal(decisions.filter(result => result.state === 'waiting').length, 2);
      assert.equal(decisions.filter(result => result.state === 'full').length, 2);
      const accepted = requests[decisions.findIndex(result => result.state === 'admitted')];
      await confirmPoolStorage(db, accepted);
      assert.deepEqual(await admitToPool(db, accepted), { state: 'admitted', prepareStorage: false });
      const queued = requests[decisions.findIndex(result => result.state === 'waiting')];
      await assert.rejects(confirmPoolStorage(db, queued), /original admission/);
      await assert.rejects(admitToPool(db, { ...accepted, leaseOwner: randomUUID() }), /lease was lost/);
      assert.equal((await db('workspace_pool_admissions').select('workspaceId')).length, 3);
      const first = await db('workspace_runs').where({ id: queued.workspaceId }).first('lastActivityAt');
      assert.deepEqual(await admitToPool(db, queued), { state: 'waiting' });
      const second = await db('workspace_runs').where({ id: queued.workspaceId }).first('lastActivityAt');
      assert.deepEqual(second, first);
    });

    it('grants eligible FIFO tickets ahead of newcomers and skips owners already at their ceiling', async () => {
      const alice = await request('alice'), aliceNext = await request('alice'), bob = await request('bob');
      const charlie = await request('charlie'), david = await request('david');
      assert.equal((await admitToPool(db, alice)).state, 'admitted');
      assert.equal((await admitToPool(db, aliceNext)).state, 'waiting');
      assert.equal((await admitToPool(db, bob)).state, 'admitted');
      assert.equal((await admitToPool(db, charlie)).state, 'waiting');
      await release(bob, 'possibly-running');
      assert.equal((await admitToPool(db, charlie)).state, 'waiting');
      await release(bob, null);
      assert.equal((await admitToPool(db, david)).state, 'waiting');
      assert.equal((await admitToPool(db, charlie)).state, 'admitted');
      await release(alice, null);
      assert.equal((await admitToPool(db, david)).state, 'waiting');
      assert.equal((await admitToPool(db, aliceNext)).state, 'admitted');
    });

    it('honors lower limits only on new grants, removes cancelled waiters, and isolates pools', async () => {
      const a = await request('a'), b = await request('b'), c = await request('c');
      assert.equal((await admitToPool(db, a)).state, 'admitted');
      assert.equal((await admitToPool(db, b)).state, 'admitted');
      const limits = { maxActive: 1, maxActivePerOwner: null, maxQueued: 1, maxQueuedPerOwner: 1 };
      assert.equal((await admitToPool(db, { ...a, limits })).state, 'admitted');
      assert.equal((await admitToPool(db, { ...c, limits })).state, 'waiting');
      await release(c, null);
      assert.equal(await db('workspace_pool_admissions').where({ workspaceId: c.workspaceId }).first(), undefined);
      const independent = { ...await request('a'), poolId: 'b'.repeat(64), limits };
      assert.equal((await admitToPool(db, independent)).state, 'admitted');
      await assert.rejects(down(db), /downgrading/);
    });

    it('grants the next eligible ticket while a canceled parent awaits cleanup', async () => {
      const first = await request('alice');
      const next = await request('bob');
      for (const item of [first, next]) {
        const closed = { ...item, limits: { ...item.limits, maxActive: 0 } };
        assert.equal((await admitToPool(db, closed)).state, 'waiting');
      }

      const { parentRunId } = await db('workspace_runs').where({ id: first.workspaceId }).first('parentRunId');
      await db('runs').where({ id: parentRunId }).update({ cancelRequestedAt: new Date() });

      assert.equal((await admitToPool(db, next)).state, 'admitted');
      assert.equal((await admitToPool(db, first)).state, 'retained');
      assert.equal(await db('workspace_pool_admissions').where({ workspaceId: first.workspaceId }).first(), undefined);
    });

    it('waits behind a zero pod budget and honors a disabled waiting queue', async () => {
      const a = await request('a'), b = await request('b');
      assert.equal((await admitToPool(db, { ...a, limits: { ...a.limits, maxActive: 0 } })).state, 'waiting');
      assert.equal((await admitToPool(db, { ...b, limits: { ...b.limits, maxActive: 0, maxQueued: 0 } })).state, 'full');
      assert.equal((await admitToPool(db, a)).state, 'admitted');
    });

    for (const [ceiling, maxActive, maxActivePerOwner, externalOwner] of [
      ['owner', 3, 1, 'alice'], ['pool', 1, null, 'bob'],
    ] as const) {
      it('refuses to park the holder at its ' + ceiling + ' ceiling while another Run can queue and resume', async () => {
        const holder = await request('alice'), sibling = await request('alice', holder), outsider = await request(externalOwner);
        const admit = (item: WorkspacePoolAdmission) => admitToPool(db, { ...item, limits: { ...item.limits, maxActive, maxActivePerOwner } });
        assert.equal((await admit(holder)).state, 'admitted');
        assert.equal((await admit(outsider)).state, 'waiting');
        assert.equal((await admit(sibling)).state, 'held_capacity');
        const rejected = await db('workspace_runs').where({ id: sibling.workspaceId }).first();
        assert.equal(rejected.status, 'retained');
        assert.equal(rejected.generation, 0);
        assert.equal(rejected.runnerId, null);
        assert.equal(rejected.renewalTokenHash, null);
        assert.equal(Boolean(rejected.poolStoragePrepared), false);
        assert.equal(await db('workspace_pool_admissions').where({ workspaceId: sibling.workspaceId }).first(), undefined);
        assert.equal((await db('workspace_pool_admissions').where({ workspaceId: holder.workspaceId }).first()).state, 'admitted');
        assert.equal((await admit(outsider)).state, 'waiting');
        await release(holder, null);
        assert.equal((await admit(outsider)).state, 'admitted');
      });
    }

    it('breaks a circular wait when two holding Runs each request one more pool slot', async () => {
      const alice = await request('alice'), bob = await request('bob');
      const aliceNext = await request('alice', alice), bobNext = await request('bob', bob);
      const admit = (item: WorkspacePoolAdmission) => admitToPool(db, { ...item, limits: { ...item.limits, maxActive: 2, maxActivePerOwner: null } });
      assert.equal((await admit(alice)).state, 'admitted');
      assert.equal((await admit(bob)).state, 'admitted');
      const competing = await Promise.all([admit(aliceNext), admit(bobNext)]);
      assert.deepEqual(competing.map(result => result.state), ['held_capacity', 'held_capacity']);
      const tickets = await db('workspace_pool_admissions').select('workspaceId', 'state');
      assert.deepEqual(new Set(tickets.map(ticket => ticket.workspaceId)), new Set([alice.workspaceId, bob.workspaceId]));
      assert(tickets.every(ticket => ticket.state === 'admitted'));
      await release(bob, null);
      const immediate = await request('alice', alice);
      assert.equal((await admit(immediate)).state, 'admitted');
      const anotherPool = { ...await request('alice', alice), poolId: 'b'.repeat(64) };
      assert.equal((await admitToPool(db, { ...anotherPool, limits: { ...anotherPool.limits, maxActive: 0 } })).state, 'waiting');
    });

    it('retires an existing holder wait ticket without jumping an earlier eligible Run in the FIFO', async () => {
      const alice = await request('alice'), bob = await request('bob'), sibling = await request('alice', alice);
      const admit = (item: WorkspacePoolAdmission) => admitToPool(db, { ...item, limits: { ...item.limits, maxActive: 2, maxActivePerOwner: null } });
      assert.equal((await admit(alice)).state, 'admitted');
      assert.equal((await admitToPool(db, { ...bob, limits: { ...bob.limits, maxActive: 0 } })).state, 'waiting');
      // A previous backend version could persist this wait even though the same parent held a slot.
      await db('workspace_runs').where({ id: sibling.workspaceId }).update({ status: 'queued' });
      await db('workspace_pool_admissions').insert({
        poolId: sibling.poolId, userId: sibling.userId,
        workspaceId: sibling.workspaceId, generation: 1, state: 'waiting'
      });
      assert.equal((await admit(sibling)).state, 'held_capacity');
      assert.equal(await db('workspace_pool_admissions').where({ workspaceId: sibling.workspaceId }).first(), undefined);
      assert.equal((await db('workspace_runs').where({ id: sibling.workspaceId }).first()).status, 'retained');
      assert.equal((await admit(bob)).state, 'admitted');
    });

    it('keeps a draining Computer queued without blocking eligible owners, and resumes its ticket in order', async () => {
      const alice = await request('alice'), bob = await request('bob'), charlie = await request('charlie');
      const aliceComputer = randomUUID();
      await db('workspace_computers').insert({ id: aliceComputer, userId: 'alice', status: 'ready' });
      await db('workspace_runs').where({ id: alice.workspaceId }).update({ computerId: aliceComputer });
      const pause = (item: WorkspacePoolAdmission) => admitToPool(db, { ...item, limits: { ...item.limits, maxActive: 0 } });
      assert.equal((await pause(alice)).state, 'waiting');
      assert.equal((await pause(bob)).state, 'waiting');
      await db('workspace_computers').where({ id: aliceComputer }).update({ status: 'draining' });
      assert.equal((await admitToPool(db, bob)).state, 'admitted');
      assert.equal((await admitToPool(db, alice)).state, 'waiting');
      assert.equal((await pause(charlie)).state, 'waiting');
      const capped = await request('david');
      assert.equal((await admitToPool(db, { ...capped, limits: { ...capped.limits, maxActive: 0, maxQueued: 2 } })).state, 'full');
      const newcomer = await request('bob');
      await db('workspace_runs').where({ id: newcomer.workspaceId }).update({ computerId: aliceComputer });
      await db('workspace_computers').where({ id: aliceComputer }).update({ status: 'ready' });
      await assert.rejects(admitToPool(db, newcomer), /not accepting/);
      assert.equal((await admitToPool(db, charlie)).state, 'waiting');
      assert.equal((await admitToPool(db, alice)).state, 'admitted');
      await release(alice, null);
      assert.equal((await admitToPool(db, charlie)).state, 'admitted');
    });

    for (const phase of ['waiting', 'admitted'] as const) {
      it('retires the ' + phase + ' ticket when the parent Run has a persisted cancellation request', async () => {
        const item = await request('owner');
        const maxActive = phase === 'waiting' ? 0 : 1;
        assert.equal((await admitToPool(db, { ...item, limits: { ...item.limits, maxActive } })).state, phase);
        if (phase === 'admitted') await confirmPoolStorage(db, item);
        await db('runs').update({ cancelRequestedAt: new Date() });
        if (phase === 'waiting') assert.equal((await admitToPool(db, item)).state, 'retained');
        else assert.equal(await issuePoolRunner(db, item, { runnerId: 'candidate', renewalTokenHash: 'unissued' }), false);
        const row = await db('workspace_runs').where({ id: item.workspaceId }).first();
        assert.equal(row.status, 'retained');
        assert.equal(row.runnerId, null);
        assert.equal(row.renewalTokenHash, null);
        assert.equal(Boolean(row.poolStoragePrepared), phase === 'admitted');
        assert.equal(await db('workspace_pool_admissions').first(), undefined);
      });
    }

    if (engine === 'pg') it('waits for a racing parent cancellation transaction before granting capacity', async () => {
      const item = await request('owner');
      assert.equal((await admitToPool(db, { ...item, limits: { ...item.limits, maxActive: 0 } })).state, 'waiting');
      const cancellation = await db.transaction();
      let grant: Promise<WorkspacePoolDecision> | undefined;
      try {
        await cancellation('runs').update({ cancelRequestedAt: new Date() });
        const { rows: [connection] } = await cancellation.raw('select pg_backend_pid() as pid');
        grant = admitToPool(db, item);
        // The waiter must actually reach the competing row lock before the cancellation commits.
        const deadline = Date.now() + 5_000;
        for (; ;) {
          const blocked = await pgAdmin!('pg_stat_activity').where({ wait_event_type: 'Lock' })
            .whereRaw('? = ANY(pg_blocking_pids(pid))', [connection.pid])
            .where('query', 'like', '%from "runs"%for update%').first('pid');
          if (blocked) break;
          assert(Date.now() < deadline, 'admission never waited for the cancellation');
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        await cancellation.commit();
      } finally {
        if (!cancellation.isCompleted()) await cancellation.rollback();
        await grant;
      }
      assert.equal((await grant!).state, 'retained');
      assert.equal(await db('workspace_pool_admissions').first(), undefined);
    });

    it('requires pool-backed Computers to be deleted even when they have no workspaces', async () => {
      const id = randomUUID();
      await db('workspace_computers').insert({ id, status: 'stopped', placement: JSON.stringify({ provider: 'kubernetes' }) });

      await assert.rejects(down(db), /delete their pool-backed Computers/);
      assert.equal(await db.schema.hasTable('workspace_pool_admissions'), true);
      assert.equal(await db.schema.hasColumn('workspace_runs', 'poolStoragePrepared'), true);

      await db('workspace_computers').where({ id }).update({ status: 'deleted' });
      await down(db);
    });

    it('preserves a legacy VM placement through upgrade and rollback and refuses retained pooled claims', async () => {
      await down(db);
      await db.schema.alterTable('workspace_runs', table => {
        table.text('placement');
        table.string('storageId');
      });
      const legacy = {
        id: randomUUID(), runnerProvider: 'docker', userId: 'owner', durable: true, status: 'retained',
        storageId: 'original-volume', placement: JSON.stringify({ provider: 'docker', profileId: 'private-vm', profileRevision: 'original' })
      };
      await db('workspace_runs').insert(legacy);
      await up(db);
      const stored = () => db('workspace_runs').where({ id: legacy.id }).first('placement', 'storageId', 'status');
      const expected = { placement: legacy.placement, storageId: legacy.storageId, status: 'retained' };
      await db('workspace_computers').insert({ id: randomUUID(), status: 'ready', placement: legacy.placement });
      assert.deepEqual(await stored(), expected);
      const pooled = await request('pool-owner');
      await db('workspace_runs').where({ id: pooled.workspaceId }).update({ status: 'retained', poolStoragePrepared: true });
      await assert.rejects(down(db), /before downgrading/);
      assert.equal(await db.schema.hasTable('workspace_pool_admissions'), true);
      const computerId = randomUUID();
      await db('workspace_computers').insert({ id: computerId, status: 'ready', placement: JSON.stringify({ provider: 'kubernetes' }) });
      await db('workspace_runs').where({ id: pooled.workspaceId }).update({ status: 'deleted', computerId });
      await assert.rejects(down(db), /delete their pool-backed Computers/);
      await db('workspace_computers').where({ id: computerId }).update({ status: 'deleted' });
      await down(db);
      assert.deepEqual(await stored(), expected);
      assert.equal(await db.schema.hasColumn('workspace_runs', 'poolStoragePrepared'), false);
      assert.equal(await db.schema.hasTable('workspace_pool_admissions'), false);
    });
  });
}
