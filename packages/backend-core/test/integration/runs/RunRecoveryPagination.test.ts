import { up as teamUp } from '../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261223000100_agent_teams.js';
import { up as waitUp } from '../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261223000200_subagent_wait_selection.js';
import assert from 'node:assert/strict';
import knex, { type Knex } from 'knex';
import sinon from 'sinon';
import { KnexRunExecutionSnapshotDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexRunExecutionSnapshotDao.js';
import { WinstonLoggerService } from '../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import type { MediaReferenceRecorder } from '../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { up as subagentsUp } from '../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261020000100_create_subagents.js';
import { up as progressUp } from '../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261022000200_add_subagent_progress.js';

describe('Run recovery scan pagination', () => {
  let db: Knex;
  let dao: KnexRunExecutionSnapshotDao;

  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.raw('PRAGMA foreign_keys = ON');
    await db.schema.createTable('users', table => table.string('id').primary());
    await db.schema.createTable('conversations', table => table.string('id').primary());
    await db.schema.createTable('runs', table => {
      table.string('id').primary();
      table.string('userId').notNullable().references('id').inTable('users');
      table.string('conversationId').notNullable().references('id').inTable('conversations');
      table.string('status');
      table.string('statusDetail');
      table.timestamp('cancelRequestedAt');
      table.timestamp('updatedAt');
      table.timestamp('createdAt');
    });
    await db.schema.createTable('run_execution_snapshots', table => {
      table.string('runId').primary();
      table.text('payload');
    });
    await db.schema.createTable('run_processing_leases', table => {
      table.string('runId').primary();
      table.string('ownerId');
      table.timestamp('expiresAt');
    });
    await subagentsUp(db);
    await progressUp(db);
    await teamUp(db);
    await waitUp(db);
    await db('users').insert({ id: 'owner' });
    await db('conversations').insert({ id: 'conversation' });

    const media: MediaReferenceRecorder = {
      addReferences: sinon.stub().resolves(), replaceReferences: sinon.stub().resolves(),
      deleteReferences: sinon.stub().resolves(), deleteReferencesForOwners: sinon.stub().resolves(),
    };
    dao = new KnexRunExecutionSnapshotDao(sinon.createStubInstance(WinstonLoggerService), db, media);
  });

  afterEach(async () => { await db.destroy(); });

  it('advances through tied timestamps without starving newer Runs behind parked approvals', async () => {
    const updatedAt = new Date('2026-10-19T12:00:00Z');
    const ids = ['parked-a', 'parked-b', 'ready-c'];

    for (const id of ids) {
      await db('runs').insert({
        id, userId: 'owner', conversationId: 'conversation',
        status: 'running', statusDetail: id.startsWith('parked') ? 'waiting_for_approval' : null,
        updatedAt, createdAt: updatedAt,
      });
      await db('run_execution_snapshots').insert({ runId: id, payload: JSON.stringify({ runId: id, trimmedMessageHistory: [] }) });
    }

    const first = await dao.listRecoverableRuns(new Date(), 2);
    assert.deepEqual(first.map(candidate => candidate.run.id), ids.slice(0, 2));

    const last = first.at(-1)!;
    const second = await dao.listRecoverableRuns(new Date(), 2, {
      runId: last.run.id, updatedAt: last.run.updatedAt,
    });
    assert.deepEqual(second.map(candidate => candidate.run.id), ['ready-c']);
  });

  it('paginates ready waits at tied timestamps without unfinished or missing dependencies taking slots', async () => {
    const updatedAt = new Date('2026-10-19T12:00:00Z');
    const asOf = new Date('2026-10-19T13:00:00Z');
    const dependencies = [
      ['parked-a', 'running'],
      ['parked-b', null],
      ['ready-c', 'completed'],
      ['ready-d', 'failed'],
      ['ready-e', 'cancelled'],
    ] as const;

    for (const [parentRunId, childStatus] of dependencies) {
      const childRunId = `child-${parentRunId}`;
      await db('runs').insert({ id: parentRunId, userId: 'owner', conversationId: 'conversation',
        status: 'running', statusDetail: 'waiting_for_subagents', updatedAt, createdAt: updatedAt });
      await db('run_execution_snapshots').insert({ runId: parentRunId,
        payload: JSON.stringify({ runId: parentRunId, trimmedMessageHistory: [] }) });
      if (childStatus) {
        await db('runs').insert({ id: childRunId, userId: 'owner', conversationId: 'conversation',
          status: childStatus, updatedAt, createdAt: updatedAt });
      }
      await db('subagent_waits').insert({ parentRunId, userId: 'owner',
        childRunIds: JSON.stringify([childRunId]), createdAt: updatedAt });
      await db('subagent_wait_runs').insert({ parentRunId, childRunId });
    }

    const first = await dao.listRecoverableRuns(asOf, 2);
    assert.deepEqual(first.map(candidate => candidate.run.id), ['ready-c', 'ready-d']);
    const last = first.at(-1)!;
    const second = await dao.listRecoverableRuns(asOf, 2, {
      runId: last.run.id, updatedAt: last.run.updatedAt,
    });
    assert.deepEqual(second.map(candidate => candidate.run.id), ['ready-e']);

    await db('runs').where({ id: 'child-parked-a' }).update({ status: 'completed' });
    const resumed = await dao.listRecoverableRuns(asOf, 2);
    assert.deepEqual(resumed.map(candidate => candidate.run.id), ['parked-a', 'ready-c']);
  });
});
