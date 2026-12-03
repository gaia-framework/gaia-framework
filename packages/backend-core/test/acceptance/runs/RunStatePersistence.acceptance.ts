import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import Docker from 'dockerode';
import knex, { type Knex } from 'knex';
import { createClient } from 'redis';
import { up as createApprovals } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20260427120000_create_run_approvals_tables.js';
import { up as createContinuations } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20261019001000_add_run_continuations.js';
import { KnexRunContinuationRepository } from '../../../src/core/infrastructure/persistence/repositories/runs/KnexRunContinuationRepository.js';
import { KnexRunEventSequenceGenerator } from '../../../src/core/infrastructure/events/run-events/KnexRunEventSequenceGenerator.js';
import { up as createRunSequences } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20261020000200_create_run_event_sequences_table.js';
import { RunRecoveryRequiredError } from '../../../src/core/domain/errors/RunRecoveryRequiredError.js';
import type { MediaReferenceRecorder } from '../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import type { RunToolCallCheckpoint } from '../../../src/core/domain/models/runs/RunApproval.js';
import type { RunToolResultListPage } from '../../../src/core/domain/models/runs/RunToolResultDiscovery.js';
import { KnexRunApprovalDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexRunApprovalDao.js';
import { RunApprovalRepositoryImpl } from '../../../src/core/infrastructure/persistence/repositories/runs/RunApprovalRepositoryImpl.js';
import { discoverRunToolResults } from '../../../src/core/infrastructure/services/runs/approval/RunToolResultDiscovery.js';

const enabled = process.env.GAIA_RUN_DURABLE_STATE_ACCEPTANCE === 'true';
const describeLive = enabled ? describe : describe.skip;

describeLive('Durable state with PostgreSQL and Redis', function () {
  this.timeout(120_000);

  const docker = new Docker();
  const containers: Docker.Container[] = [];
  let db: Knex;
  let redis: ReturnType<typeof createClient>;

  before(async () => {
    const password = randomBytes(24).toString('hex');
    const postgresPort = await startContainer('postgres:18-alpine', 5432, [`POSTGRES_PASSWORD=${password}`]);
    const redisPort = await startContainer('redis:7.4.5-alpine', 6379);

    db = knex({ client: 'pg', connection: { host: '127.0.0.1', port: postgresPort, user: 'postgres', password, database: 'postgres' } });
    redis = createClient({ url: `redis://127.0.0.1:${redisPort}` });
    redis.on('error', () => {});
    await redis.connect();

    for (let attempt = 0; ; attempt += 1) {
      try {
        await db.raw('SELECT 1');
        break;
      } catch (error) {
        if (attempt >= 60) throw error;

        await delay(500);
      }
    }

    await db.raw('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
    await db.schema.createTable('runs', table => {
      table.uuid('id').primary();
      table.string('userId').nullable();
      table.string('status').notNullable();
      table.timestamp('cancelRequestedAt');
    });
    await createApprovals(db);
    await createContinuations(db);
    await db.schema.createTable('run_events', table => {
      table.uuid('runId');
      table.integer('sequence');
    });
    await db.schema.createTable('run_recovery_projections', table => {
      table.uuid('runId').primary();
      table.integer('latestSequence');
    });
    await createRunSequences(db);
    await db.schema.createTable('run_processing_leases', table => {
      table.uuid('runId').primary();
      table.string('ownerId').notNullable();
      table.timestamp('expiresAt').notNullable();
    });
  });

  after(async () => {
    if (redis?.isOpen) await redis.quit();

    await db?.destroy();

    for (const container of containers) {
      await container.remove({ force: true });
    }
  });

  it('serializes competing continuation revisions and rejects the replaced worker', async () => {
    const runId = randomUUID();
    const authority = { runId, ownerId: 'first-worker' };

    await db('runs').insert({ id: runId, status: 'running' });
    await db('run_processing_leases').insert({ ...authority, expiresAt: new Date(Date.now() + 60_000) });

    const references: MediaReferenceRecorder = {
      addReferences: async () => {}, replaceReferences: async () => {},
      deleteReferences: async () => {}, deleteReferencesForOwners: async () => {},
    };
    const repository = new KnexRunContinuationRepository(db, references);
    const state = { version: 1 as const, revision: 0, runId, rounds: 1, compactions: 0 };
    const competing = await Promise.allSettled([repository.save(state, authority), repository.save(state, authority)]);

    assert.equal(competing.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(competing.filter(result => result.status === 'rejected').length, 1);

    const saved = await repository.get(runId);

    assert.equal(saved?.revision, 1);
    await db('run_processing_leases').where({ runId }).update({ ownerId: 'replacement-worker' });

    await assert.rejects(repository.save({ ...saved!, rounds: 2 }, authority), RunRecoveryRequiredError);
    assert.equal((await repository.get(runId))?.rounds, 1);
  });

  it('preserves SQL sequence identities across Redis loss and replacement without lowering outstanding allocations', async () => {
    const runId = randomUUID();
    const key = `gaia:runs:sequence:${runId}`;

    await db('runs').insert({ id: runId, status: 'running' });
    await db('run_events').insert({ runId, sequence: 105 });

    const generator = new KnexRunEventSequenceGenerator(db);

    await redis.set(key, '3', { EX: 60 });
    await generator.initialize(runId, 105);

    assert.equal(await generator.next(runId), 106);
    await redis.del(key);

    const replacement = new KnexRunEventSequenceGenerator(db);

    await replacement.initialize(runId, 99);

    assert.equal(await replacement.next(runId), 107);

    const parallel = await Promise.all(Array.from({ length: 20 }, (_, index) =>
      (index % 2 ? generator : replacement).next(runId)));

    assert.equal(new Set(parallel).size, 20);
    assert.equal(Math.min(...parallel), 108);
    await generator.clear(runId);
    await replacement.initialize(runId, 0);

    assert.equal(await replacement.next(runId), 128);
    assert.equal(await redis.get(key), null);
    assert.equal((await db('run_event_sequences').where({ runId }).first()).lastSequence, 128);
    assert.deepEqual((await db('run_events').where({ runId })).map(row => row.sequence), [105]);
  });

  it('discovers owner-scoped results through precise PostgreSQL checkpoint and call-offset cursors', async () => {
    const runId = randomUUID();
    const otherRunId = randomUUID();
    const owner = randomUUID();

    await db('runs').insert([{ id: runId, userId: owner, status: 'running' },
    { id: otherRunId, userId: 'other-owner', status: 'running' }]);

    const references: MediaReferenceRecorder = {
      addReferences: async () => {}, replaceReferences: async () => {},
      deleteReferences: async () => {}, deleteReferencesForOwners: async () => {},
    };
    const repository = new RunApprovalRepositoryImpl(new KnexRunApprovalDao(db, references));
    const [firstId, secondId] = [randomUUID(), randomUUID()].sort((left, right) => left.localeCompare(right));
    const privateId = randomUUID();
    const call = (id: string, executionStatus: RunToolCallCheckpoint['executionStatus'] = 'succeeded'): RunToolCallCheckpoint => ({
      providerCallId: id, toolName: `tool-${id}`, executionStatus, approvalRequired: false, approvalStatus: 'not_required',
      toolArgumentsHash: 'hash', toolArguments: { private: 'arguments' }, output: { private: 'original-result' },
    });
    const insert = async (id: string, calls: RunToolCallCheckpoint[], createdAt: string, checkpointRunId = runId) => {
      await db('run_approval_checkpoints').insert({
        id, runId: checkpointRunId, approvalRequestId: 'none', provider: 'chat_completions',
        status: calls.some(item => item.executionStatus === 'pending') ? 'executing' : 'consumed',
        durableExecution: true, baseSnapshotRunId: checkpointRunId, baseMessageCount: 0,
        continuationDelta: JSON.stringify([{ private: 'continuation' }]), toolCalls: JSON.stringify(calls),
        createdAt, updatedAt: createdAt,
      });
    };
    // PostgreSQL stores microseconds that JavaScript Date cannot preserve. Both IDs
    // share the exact timestamp, requiring the UUID tie-breaker as well as call offsets.
    await insert(firstId, [call('a1'), call('a2'), call('a3')], '2026-10-20T12:00:00.123456Z');
    await insert(secondId, [call('b1', 'failed'), call('b2', 'skipped')], '2026-10-20T12:00:00.123456Z');
    await insert(privateId, [call('private')], '2026-10-20T12:00:00.123456Z', otherRunId);

    for (let index = 0; index < 22; index++) await insert(randomUUID(), [], '2026-10-20T12:00:00.123457Z');

    await insert(randomUUID(), Array.from({ length: 205 }, (_, index) => call(`pending-${index}`, 'pending')),
      '2026-10-20T12:00:00.123458Z');
    await insert(randomUUID(), [call('last')], '2026-10-20T12:00:00.123459Z');

    const precision = await db('run_approval_checkpoints').where({ id: firstId })
      .select(db.raw('to_char(??, ?) as fraction', ['createdAt', 'US'])).first();

    assert.equal(precision.fraction, '123456', 'The test must preserve real database microsecond precision');

    const queries: Array<{ sql: string; bindings?: readonly unknown[] }> = [];
    const capture = (query: { sql: string; bindings?: readonly unknown[] }) => queries.push(query);

    db.on('query', capture);

    const pages: RunToolResultListPage[] = [];
    const seenCursors = new Set<string>();

    try {
      let cursor: string | undefined;

      do {
        const page = await discoverRunToolResults(repository, runId, owner, { cursor, limit: 2 });

        assert(page);
        pages.push(page);

        assert(page.results.length <= 2);

        if (pages.length === 1) {
          assert.deepEqual(page.results.map(result => result.providerCallId), ['a1', 'a2']);
          await insert(randomUUID(), [call('new-after-listing')], '2026-10-20T12:00:00.123460Z');
        }

        cursor = page.nextCursor;

        if (cursor) {
          assert(!seenCursors.has(cursor), 'Empty and pending checkpoints must advance the cursor');
          seenCursors.add(cursor);
        }

        assert(pages.length < 10, 'Pagination must end at its original checkpoint watermark');
      } while (cursor);
    } finally {
      db.off('query', capture);
    }

    assert.deepEqual(pages.flatMap(page => page.results.map(result => result.providerCallId)), ['a1', 'a2', 'a3', 'b1', 'b2', 'last']);
    assert(pages.some(page => page.results.length === 0 && page.nextCursor), 'Bounded scanning must support empty continuation pages');

    const checkpointReads = queries.filter(query => query.sql.startsWith('select') && query.sql.includes('run_approval_checkpoints'));

    assert.equal(checkpointReads.length, pages.length * 2, 'Each page makes exactly two bounded checkpoint reads');
    assert(checkpointReads.every(query => query.sql.includes('limit') && query.sql.includes('userId')));
    assert(checkpointReads.every(query => !query.sql.includes('continuationDelta')));
    assert(checkpointReads.filter(query => query.sql.includes('toolCalls')).every(query => query.bindings?.at(-1) === 21));
    assert(!JSON.stringify(pages).includes('private'));
    assert.deepEqual(Object.keys(pages[0].results[0]).sort((left, right) => left.localeCompare(right)),
      ['checkpointId', 'executionStatus', 'providerCallId', 'runId', 'toolName']);
    assert.deepEqual(await discoverRunToolResults(repository, runId, 'other-owner', {}), { results: [] });

    const freshResults: string[] = [];
    let freshCursor: string | undefined;
    let freshPages = 0;

    do {
      const fresh = await discoverRunToolResults(repository, runId, owner, { cursor: freshCursor, limit: 50 });

      assert(fresh);
      freshResults.push(...fresh.results.map(result => result.providerCallId));
      freshCursor = fresh.nextCursor;

      assert(++freshPages < 10);
    } while (freshCursor);

    assert.deepEqual(freshResults, ['a1', 'a2', 'a3', 'b1', 'b2', 'last', 'new-after-listing']);

    const originalCursor = JSON.parse(Buffer.from(pages[0].nextCursor!, 'base64url').toString('utf8')) as Record<string, unknown>;

    for (const mutation of [{ checkpointId: 'not-a-uuid' }, { throughCheckpointId: 'not-a-uuid' },
    { checkpointId: randomUUID() }, { checkpointId: privateId }, { throughCheckpointId: privateId }]) {
      const cursor = Buffer.from(JSON.stringify({ ...originalCursor, ...mutation })).toString('base64url');

      assert.equal(await discoverRunToolResults(repository, runId, owner, { cursor }), null,
        'Malformed, absent and cross-owner cursor identities must be equally unavailable');
    }
  });

  async function startContainer(image: string, port: number, environment: string[] = []): Promise<number> {
    await ensureImage(image);

    const binding = `${port}/tcp`;
    const container = await docker.createContainer({
      name: `gaia-durable-state-${randomUUID()}`,
      Image: image,
      Env: environment,
      ExposedPorts: { [binding]: {} },
      HostConfig: { PortBindings: { [binding]: [{ HostIp: '127.0.0.1', HostPort: '' }] } },
      Labels: { 'gaia.acceptance': 'run-state-persistence' },
    });

    containers.push(container);
    await container.start();

    const assignedPort = (await container.inspect()).NetworkSettings.Ports[binding]?.[0]?.HostPort;

    assert(assignedPort, 'Docker must allocate an isolated database port');

    return Number(assignedPort);
  }

  async function ensureImage(image: string): Promise<void> {
    try {
      await docker.getImage(image).inspect();
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode !== 404) throw error;

      const stream = await docker.pull(image);

      await new Promise<void>((resolve, reject) => {
        docker.modem.followProgress(stream, (failure: Error | null) => {
          if (failure) reject(failure);
          else resolve();
        });
      });
    }
  }
});
