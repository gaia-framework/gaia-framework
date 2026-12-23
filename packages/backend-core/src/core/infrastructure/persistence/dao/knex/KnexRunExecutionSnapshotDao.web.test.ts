import { up as teamUp } from '../../db/knex/migrations/subagents/20261223000100_agent_teams.js';
import { up as waitUp } from '../../db/knex/migrations/subagents/20261223000200_subagent_wait_selection.js';
import assert from 'node:assert/strict';
import createKnex, { type Knex } from 'knex';
import sinon from 'sinon';
import type { PersistedStartRunInput } from '../../../../domain/models/runs/RunExecutionSnapshot.js';
import type { MediaReferenceRecorder } from '../../repositories/media/KnexMediaReferenceRecorder.js';
import { WinstonLoggerService } from '../../../services/logging/WinstonLoggerService.js';
import { KnexRunExecutionSnapshotDao } from './KnexRunExecutionSnapshotDao.js';

describe('KnexRunExecutionSnapshotDao verifier policy persistence', () => {
  let db: Knex;

  beforeEach(async () => {
    db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.schema.createTable('run_execution_snapshots', table => {
      table.string('runId').primary();
      table.text('payload').notNullable();
      table.json('inspectionVersions');
      table.timestamp('createdAt').notNullable();
      table.timestamp('updatedAt').notNullable();
    });
    await db.schema.createTable('runs', table => {
      table.string('id').primary();
      table.string('status');
      table.string('userId');
      table.string('statusDetail');
      table.timestamp('cancelRequestedAt');
      table.timestamp('createdAt');
      table.timestamp('updatedAt');
    });
    await db.schema.createTable('run_processing_leases', table => {
      table.string('runId').primary();
      table.string('ownerId');
      table.timestamp('expiresAt');
    });
    await db.schema.createTable('subagent_waits', table => {
      table.string('parentRunId').primary();
      table.string('userId').notNullable();
    });
    await db.schema.alterTable('subagent_waits', table => table.bigInteger('timeoutAt').nullable());
    await db.schema.createTable('subagent_observations', table => {
      table.string('parentRunId'); table.string('childRunId'); table.string('userId');
    });
    await db.schema.createTable('users', table => table.string('id').primary());
    await teamUp(db);
    await waitUp(db);
    await db.schema.createTable('subagent_wait_runs', table => {
      table.string('parentRunId').notNullable();
      table.string('childRunId').notNullable();
    });
    await db.schema.createTable('subagent_reports', table => {
      table.string('id').primary();
      table.string('userId').notNullable();
      table.string('parentRunId').notNullable();
      table.string('childRunId').notNullable();
      table.string('deliveredBy').nullable();
    });
  });

  afterEach(async () => { await db.destroy(); });

  function dao(): KnexRunExecutionSnapshotDao {
    const media: MediaReferenceRecorder = {
      addReferences: sinon.stub().resolves(), replaceReferences: sinon.stub().resolves(),
      deleteReferences: sinon.stub().resolves(), deleteReferencesForOwners: sinon.stub().resolves(),
    };

    return new KnexRunExecutionSnapshotDao(sinon.createStubInstance(WinstonLoggerService), db, media);
  }

  function input(): PersistedStartRunInput {
    return { runId: 'run', userId: 'user', conversationId: 'conversation', triggerMessageId: 'trigger',
      model: 'openai/gpt-5.4-mini', instructions: '', trimmedMessageHistory: [],
      webRetrievalPolicy: { enabled: true, firecrawlFallbackEnabled: false, retentionDays: 30 } };
  }

  it('roundtrips verifier settings through actual SQL JSON and a fresh recovery DAO without aliasing', async () => {
    const verifier = { model: 'openai/gpt-6.1-sol', maxTokens: 8192, reasoningEffort: 'high' as const };
    const saved = input();

    saved.webRetrievalPolicy = { ...saved.webRetrievalPolicy!, auditVerifier: verifier };

    const expected = structuredClone(saved);

    await dao().save(saved.runId, saved);

    const now = new Date();

    await db('runs').insert({ id: saved.runId, status: 'running', createdAt: now, updatedAt: now });
    verifier.model = 'client/changed-after-save';

    const stored = await db('run_execution_snapshots').where({ runId: saved.runId }).first();

    assert.deepEqual(JSON.parse(stored.payload), expected);

    const recoveredDao = dao();
    const loaded = await recoveredDao.getByRunId(saved.runId);

    assert.deepEqual(loaded?.input, expected);
    assert.deepEqual((await recoveredDao.listRecoverableRuns(now, 10))[0].input, expected);

    if (loaded?.input.webRetrievalPolicy?.auditVerifier) {
      Object.assign(loaded.input.webRetrievalPolicy.auditVerifier, { model: 'client/changed-return-value' });
    }

    assert.deepEqual((await dao().getByRunId(saved.runId))?.input, expected);
  });

  it('preserves an older snapshot without selecting or manufacturing a verifier', async () => {
    const saved = input();

    await dao().save(saved.runId, saved);

    const loaded = await dao().getByRunId(saved.runId);

    assert.deepEqual(loaded?.input, saved);
    assert.equal(Object.hasOwn(loaded!.input.webRetrievalPolicy!, 'auditVerifier'), false);
  });
});
