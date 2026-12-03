import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { up as configurationUp, down as configurationDown } from '../migrations/subagents/20261020000200_add_subagent_configuration.js';
import { up as createSubagents } from '../migrations/subagents/20261020000100_create_subagents.js';
import { up as retainedUp, down as retainedDown } from '../migrations/subagents/20261021000200_add_retained_subagents.js';
import { up as createRunEvents } from '../migrations/runs/20260322164906_create_run_events_table.js';
import { up as createApprovals } from '../migrations/runs/20260427120000_create_run_approvals_tables.js';
import { up as createToolInvocations } from '../migrations/runs/20260503000100_create_tool_invocations_table.js';

describe('Subagent transactional migration rollback (SQLite)', () => {
  let db: Knex;
  const now = new Date('2026-10-27T12:00:00Z');

  beforeEach(async () => {
    db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.raw('PRAGMA foreign_keys = ON');
    await db.schema.createTable('users', table => table.string('id').primary());
    await db.schema.createTable('assistants', table => table.string('id').primary());
    await db.schema.createTable('conversations', table => {
      table.string('id').primary();
      table.string('assistantId').references('id').inTable('assistants').onDelete('SET NULL');
    });
    await db.schema.createTable('messages', table => {
      table.string('id').primary();
      table.string('conversationId').references('id').inTable('conversations').onDelete('CASCADE');
    });
    await db.schema.createTable('runs', table => {
      table.string('id').primary();
      table.string('conversationId').references('id').inTable('conversations').onDelete('CASCADE');
    });
    await createRunEvents(db);
    await createApprovals(db);
    await createToolInvocations(db);
  });

  afterEach(async () => db.destroy());

  it('preserves Run history, approvals, invocations and Conversation links when removing configuration', async () => {
    const migration = migrationConfig('configuration', configurationUp, configurationDown);
    await db.migrate.latest(migration);
    await seedRunHistory();
    const tables = ['assistants', 'conversations', 'messages', 'runs', 'run_events',
      'run_approval_checkpoints', 'run_approval_requests', 'tool_invocations'];
    const before = await snapshot(tables);

    await db.migrate.rollback(migration);

    const after = await snapshot(tables);
    const removed = new Set(['purpose', 'delegation', 'subagentId', 'parentRunId', 'rootRunId']);
    expect(after).to.deep.equal(before.map(rows => rows.map(row =>
      Object.fromEntries(Object.entries(row).filter(([key]) => !removed.has(key))))));
    for (const [table, column] of [['runs', 'subagentId'], ['runs', 'parentRunId'], ['runs', 'rootRunId'],
      ['assistants', 'delegation'], ['conversations', 'purpose'], ['conversations', 'delegation']]) {
      expect(await db.schema.hasColumn(table, column), `${table}.${column}`).to.equal(false);
    }
    await assertForeignKeys();
  });

  it('preserves admissions and observations when removing retained worker lineage', async () => {
    await configurationUp(db);
    await createSubagents(db);
    await seedRunHistory();
    await db('users').insert({ id: 'owner' });
    await db('subagent_roots').insert({ rootRunId: 'parent', userId: 'owner' });
    await db('subagents').insert({ id: 'worker', userId: 'owner', parentRunId: 'parent', rootRunId: 'parent',
      conversationId: 'conversation', configuration: '{}', spawnIdempotencyKey: 'spawn',
      lifecycle: 'open', revision: 1, createdAt: now, updatedAt: now });
    await db('subagent_admissions').insert({ runId: 'child', subagentId: 'worker', userId: 'owner',
      sequence: 1, content: '[]', idempotencyKey: 'assign', requestHash: 'hash', state: 'settled',
      createdAt: now, updatedAt: now });
    await db('subagent_observations').insert({ userId: 'owner', parentRunId: 'parent', childRunId: 'child' });
    const tables = ['subagents', 'subagent_admissions', 'subagent_observations'];
    const before = await snapshot(tables);
    const migration = migrationConfig('retained', retainedUp, retainedDown);
    await db.migrate.latest(migration);
    expect(await db('subagents').first('parentConversationId')).to.deep.equal({ parentConversationId: 'conversation' });
    expect(await db('subagent_admissions').first('parentRunId', 'rootRunId', 'configuration'))
      .to.deep.equal({ parentRunId: 'parent', rootRunId: 'parent', configuration: '{}' });

    await db.migrate.rollback(migration);

    expect(await snapshot(tables)).to.deep.equal(before);
    expect(await db.schema.hasColumn('subagents', 'parentConversationId')).to.equal(false);
    for (const column of ['parentRunId', 'rootRunId', 'configuration']) {
      expect(await db.schema.hasColumn('subagent_admissions', column), column).to.equal(false);
    }
    await assertForeignKeys();
  });

  function migrationConfig(name: string, up: (knex: Knex) => Promise<void>, down: (knex: Knex) => Promise<void>) {
    return {
      tableName: `subagent_${name}_rollback_test`,
      migrationSource: {
        async getMigrations() { return [name]; },
        getMigrationName(value: string) { return value; },
        async getMigration() {
          return { up, down: async (transaction: Knex) => {
            expect(transaction.isTransaction).to.equal(true);
            expect((await transaction.raw('PRAGMA foreign_keys'))[0].foreign_keys).to.equal(1);
            await down(transaction);
          } };
        },
      },
    };
  }

  async function snapshot(tables: string[]): Promise<Record<string, unknown>[][]> {
    return Promise.all(tables.map(table => db(table).select('*')));
  }

  async function assertForeignKeys(): Promise<void> {
    expect((await db.raw('PRAGMA foreign_keys'))[0].foreign_keys).to.equal(1);
    expect(await db.raw('PRAGMA foreign_key_check')).to.deep.equal([]);
  }

  async function seedRunHistory(): Promise<void> {
    await db('assistants').insert({ id: 'assistant' });
    await db('conversations').insert({ id: 'conversation', assistantId: 'assistant' });
    await db('messages').insert({ id: 'message', conversationId: 'conversation' });
    await db('runs').insert({ id: 'parent', conversationId: 'conversation' });
    await db('run_events').insert({ id: 'event', runId: 'parent', sequence: 1, type: 'run.started', payload: '{}' });
    await db('run_approval_checkpoints').insert({ id: 'checkpoint', runId: 'parent', approvalRequestId: 'approval',
      provider: 'test', status: 'pending', baseSnapshotRunId: 'parent', baseMessageCount: 1,
      continuationDelta: '[]', toolCalls: '[]' });
    await db('run_approval_requests').insert({ id: 'approval', runId: 'parent', checkpointId: 'checkpoint',
      userId: 'owner', approvalBatchHash: 'hash', status: 'pending', summary: 'Retained approval', gatedToolCalls: '[]' });
    await db('tool_invocations').insert({ id: 'invocation', runId: 'parent', conversationId: 'conversation',
      messageId: 'message', toolId: 'test', functionName: 'test', status: 'pending' });
  }
});
