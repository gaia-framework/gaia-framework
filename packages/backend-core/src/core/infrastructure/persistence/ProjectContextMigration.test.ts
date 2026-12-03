import assert from 'node:assert/strict';
import createKnex, { type Knex } from 'knex';
import { randomUUID } from 'node:crypto';
import { addProjectContextSchema } from './ProjectContextSchema.test.fixture.js';
import { up as createProjects } from './db/knex/migrations/conversations/20261115000100_add_projects.js';

for (const dialect of ['sqlite', ...(process.env.GAIA_PROJECT_CONTEXT_PG_PORT ? ['postgres'] : [])]) {
describe(`Project context upgrade of pre-existing subagents (${dialect})`, () => {
  let db: Knex;
  let schema: string | undefined;

  beforeEach(async () => {
    if (dialect === 'postgres') {
      schema = `project_migration_${randomUUID().replaceAll('-', '')}`;
      db = createKnex({ client: 'pg', connection: { host: '127.0.0.1',
        port: Number(process.env.GAIA_PROJECT_CONTEXT_PG_PORT), database: 'gaia_project_context',
        user: 'postgres', password: 'disposable_project_context' }, searchPath: [schema], pool: { min: 0, max: 4 } });
      await db.raw('CREATE SCHEMA ??', [schema]);
    } else {
      db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    }
    await db.schema.createTable('users', table => table.string('id').primary());
    await db('users').insert([{ id: 'owner' }, { id: 'other' }]);
    await db.schema.createTable('conversations', table => {
      table.string('id').primary();
      table.string('userId');
      table.string('purpose').defaultTo('chat');
      table.timestamp('lastActivityAt');
    });
    await db.schema.createTable('runs', table => {
      table.string('id').primary();
      table.string('userId');
      table.string('conversationId');
      table.string('subagentId');
      table.string('statusDetail');
    });
    await db.schema.createTable('subagents', table => {
      table.string('id').primary();
      table.string('userId');
      table.string('conversationId');
      table.string('parentRunId');
      table.string('parentConversationId');
      table.text('configuration');
    });
    await db.schema.createTable('subagent_admissions', table => {
      table.string('runId').primary();
      table.string('userId');
      table.string('subagentId');
      table.string('parentRunId');
      table.text('configuration');
    });
    await db.schema.createTable('run_execution_snapshots', table => {
      table.string('runId').primary();
      table.text('payload');
    });
  });

  afterEach(async () => {
    if (schema) await db.raw('DROP SCHEMA ?? CASCADE', [schema]);
    await db.destroy();
    schema = undefined;
  });

  async function seed(statusDetail: string, parentOwner = 'owner', contextScope?: unknown): Promise<void> {
    await db('conversations').insert([
      { id: 'chat', userId: parentOwner, purpose: 'chat' },
      { id: 'internal', userId: 'owner', purpose: 'subagent' },
    ]);
    await db('runs').insert([
      { id: 'parent', userId: parentOwner, conversationId: 'chat' },
      { id: 'child', userId: 'owner', conversationId: 'internal', subagentId: 'worker', statusDetail },
    ]);
    const configuration = JSON.stringify({ model: 'fixture', instructions: 'Preserve instructions', contextScope });
    await db('subagents').insert({ id: 'worker', userId: 'owner', conversationId: 'internal',
      parentRunId: 'parent', parentConversationId: 'chat', configuration });
    await db('subagent_admissions').insert({ runId: 'child', userId: 'owner', subagentId: 'worker',
      parentRunId: 'parent', configuration });
    await db('run_execution_snapshots').insert(['parent', 'child'].map(runId => ({ runId,
      payload: JSON.stringify({ contextScope, continuation: 'preserve-checkpoint', trimmedMessageHistory: [] }) })));
  }

  for (const status of ['queued_subagent', 'waiting_for_approval']) {
    it(`backfills owned ${status} child configuration and recovery snapshots`, async () => {
      await seed(status);
      await addProjectContextSchema(db);
      const expected = { version: 1, projectId: null, mode: 'default' };

      for (const table of ['subagents', 'subagent_admissions']) {
        const row = await db(table).first('configuration');
        assert.deepEqual(JSON.parse(row.configuration), {
          model: 'fixture', instructions: 'Preserve instructions', contextScope: expected,
        });
      }

      for (const row of await db('run_execution_snapshots')) {
        const input = JSON.parse(row.payload);
        assert.deepEqual(input.contextScope, expected);
        assert.equal(input.continuation, 'preserve-checkpoint');
      }
    });
  }

  it('does not manufacture authority from a foreign parent', async () => {
    await seed('queued_subagent', 'other');
    await addProjectContextSchema(db);

    assert.equal(JSON.parse((await db('subagents').first()).configuration).contextScope, undefined);
    assert.equal(JSON.parse((await db('run_execution_snapshots').where({ runId: 'child' }).first()).payload).contextScope, undefined);
  });

  it('inherits the owned parent Default project without copying it onto the internal conversation', async () => {
    await seed('queued_subagent');
    await db.schema.createTable('instructions', table => table.uuid('id').primary());
    await createProjects(db);
    await db('projects').insert({ id: 'project', userId: 'owner', name: 'Legacy project', createdAt: new Date(), updatedAt: new Date() });
    await db('conversations').where({ id: 'chat' }).update({ projectId: 'project' });
    await addProjectContextSchema(db);

    assert.deepEqual(JSON.parse((await db('subagents').first()).configuration).contextScope,
      { version: 1, projectId: 'project', mode: 'default' });
    assert.equal((await db('conversations').where({ id: 'internal' }).first()).projectId, null);
  });

  it('does not backfill missing child scope from a restricted parent snapshot', async () => {
    await seed('waiting_for_approval');
    await db('run_execution_snapshots').where({ runId: 'parent' }).update({ payload: JSON.stringify({
      contextScope: { version: 1, projectId: 'private-project', mode: 'project-only' },
    }) });
    await addProjectContextSchema(db);

    assert.equal(JSON.parse((await db('subagents').first()).configuration).contextScope, undefined);
    assert.equal(JSON.parse((await db('run_execution_snapshots').where({ runId: 'child' }).first()).payload).contextScope, undefined);
  });

  it('preserves captured restricted scope rather than downgrading it to personal', async () => {
    const contextScope = { version: 1, projectId: 'private-project', mode: 'project-only' };
    await seed('waiting_for_approval', 'owner', contextScope);
    await addProjectContextSchema(db);

    assert.deepEqual(JSON.parse((await db('subagents').first()).configuration).contextScope, contextScope);
    assert.deepEqual(JSON.parse((await db('run_execution_snapshots').where({ runId: 'child' }).first()).payload).contextScope, contextScope);
  });
});
}
