import 'reflect-metadata';
import assert from 'node:assert/strict';
import { Container } from 'inversify';
import knex, { type Knex } from 'knex';
import CoreTypes from '../../../core/infrastructure/di/types.js';
import { InsightService } from '../../proactive-intelligence/application/InsightService.js';
import { Activity, sourceLimit } from '../application/Activity.js';
import { feeds } from './GaiaActivity.js';

const at = '2026-12-15T12:00:00.000Z';
const scope = { projectId: null, version: 1, mode: 'default' };
const userId = 'owner';
const common = { updatedAt: at, userId };

async function database(db: Knex) {
  const schema = {
    conversations: 'id userId purpose projectId assistantId',
    task_executions: 'id taskDefinitionId userId status',
    watchers: 'id userId status updatedAt definition conversationId revision nextCheckAt',
    task_definitions:
      'id userId status updatedAt originConversationId targetConversationId payload nextTriggerAt version',
    workflows: 'id userId projectId name',
    workflow_executions:
      'id userId workflowId projectId parentExecutionId conversationId status updatedAt contextScope sequence',
    runs: 'id userId status updatedAt parentRunId origin createdAt conversationId projectId statusDetail',
  };
  for (const [table, fields] of Object.entries(schema)) {
    await db.schema.createTable(table, (t) => {
      fields.split(' ').forEach((field) => t.text(field));
      if (table === 'conversations') t.boolean('fresh').defaultTo(false);
    });
  }
}

describe('SQLite Activity source access', () => {
  let db: Knex;
  let app: Activity;
  let revoked: boolean;
  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await database(db);
    revoked = false;
    const c = new Container();
    c.bind(CoreTypes.KnexClient).toConstantValue(db);
    c.bind<Pick<InsightService, 'delegationGoals' | 'validScope'>>(InsightService).toConstantValue({
      delegationGoals: async () => [],
      validScope: async (owner, scope) =>
        owner === userId && !(revoked && (scope.projectId || scope.assistantId)),
    });
    app = new Activity({ store: { list: async () => [] }, visible: async () => true }, feeds(c));
  });
  afterEach(async () => {
    await db.destroy();
  });

  it('rechecks owner, Fresh, deleted conversations and project access for every read', async () => {
    await db('conversations').insert({ userId, id: 'chat', purpose: 'chat', projectId: 'project' });
    const contextScope = { ...scope, projectId: 'project' };
    await db('watchers').insert({
      ...common,
      id: 'w',
      conversationId: 'chat',
      status: 'needs_attention',
      definition: JSON.stringify({ contextScope, name: 'Watch' }),
      revision: 1,
    });
    await db('task_definitions').insert({
      ...common,
      id: 't',
      status: 'active',
      originConversationId: 'chat',
      payload: JSON.stringify({ kind: 'message', subject: 'Reminder', content: ['private'] }),
    });
    await db('runs').insert({
      ...common,
      id: 'r',
      conversationId: 'chat',
      projectId: 'project',
      status: 'running',
      statusDetail: 'waiting_for_approval',
    });
    assert.equal((await app.summary('other')).active, 0);
    const page = await app.page(userId, {});
    assert.deepEqual(page.partial, []);
    assert.equal(page.active, 3);
    assert.equal(page.needsYou, 2);
    assert.ok(!JSON.stringify(await app.page(userId, { section: 'monitoring' })).includes('private'));
    revoked = true;
    assert.equal((await app.summary(userId)).active, 0);
    revoked = false;
    await db('conversations').update({ fresh: true });
    assert.equal((await app.summary(userId)).active, 0);
    await db('conversations').delete();
    assert.equal((await app.summary(userId)).active, 0);
  });

  it('omits child executions, stale owners and missing definitions, marks unknown states as partial', async () => {
    await db('workflows').insert({ id: 'w', userId, name: 'Release' });
    const e = {
      ...common,
      workflowId: 'w',
      status: 'running',
      contextScope: JSON.stringify(scope),
      sequence: 1,
    };
    await db('workflow_executions').insert([
      { ...e, id: 'root' },
      { ...e, id: 'child', parentExecutionId: 'root' },
      { ...e, id: 'future', status: 'new' },
      { ...e, id: 'private', contextScope: JSON.stringify({ ...scope, fresh: true }) },
      { ...e, id: 'other', userId: 'other' },
      { ...e, id: 'deleted', workflowId: 'deleted' },
    ]);
    const result = await app.page(userId, {});
    assert.deepEqual(result.partial, ['workflow']);
    assert.deepEqual(
      result.items.map((row) => row.sourceId),
      ['root'],
    );
    await db('workflows').delete();
    assert.equal((await app.summary(userId)).active, 0);
  });

  it('shows a running recurrence once, with the schedule rather than a duplicate execution row', async () => {
    await db('task_definitions').insert({ ...common, id: 'd', status: 'active', payload: '{"kind":"run"}' });
    const child = { taskDefinitionId: 'd', status: 'awaiting_run' };
    await db('task_executions').insert({ ...child, id: 'other', userId: 'other' });
    assert.equal((await app.page(userId, {})).items.length, 0);
    await db('task_executions').insert({ ...child, id: 'execution', userId });
    const result = await app.page(userId, {});
    assert.deepEqual(result.partial, []);
    assert.equal(result.active, 1);
    assert.deepEqual(
      result.items.map((item) => item.status),
      ['running'],
    );
  });

  it('keeps scanning after a completely hidden window and orders tied history across sources', async () => {
    const hidden = { ...common, status: 'completed', conversationId: 'missing', definition: '{}' };
    await db.batchInsert(
      'watchers',
      Array.from({ length: sourceLimit }, (_, i) => ({ ...hidden, id: String(i) })),
      50,
    );
    await db('watchers').insert({ ...hidden, id: 'visible', conversationId: null });
    await db('task_definitions').insert({
      ...common,
      id: 'visible',
      status: 'completed',
      payload: '{"kind":"message"}',
    });
    await db('workflows').insert({ id: 'w', userId, name: 'Build' });
    await db('workflow_executions').insert({
      ...common,
      id: 'visible',
      workflowId: 'w',
      status: 'completed',
      contextScope: JSON.stringify(scope),
      sequence: 4,
    });
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await app.page(userId, { section: 'history', limit: 1, cursor });
      assert.deepEqual(page.partial, []);
      assert.equal(page.active, 0);
      assert.equal(page.items.length, 1);
      seen.push(page.items[0].id);
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(seen, ['workflow:visible', 'watcher:visible', 'task:visible']);
  });

  it('pages older active work and complete history through multiple SQL windows', async () => {
    const t = { ...common, status: 'completed', payload: '{"kind":"message"}' };
    await db.batchInsert(
      'task_definitions',
      Array.from({ length: sourceLimit * 3 + 1 }, (_, i) => ({ ...t, id: String(i) })),
      50,
    );
    await db('task_definitions').insert({
      ...t,
      id: 'old',
      updatedAt: '2024-01-01T00:00:00Z',
      status: 'active',
    });
    const result = await app.page(userId, { section: 'monitoring' });
    assert.deepEqual(result.partial, []);
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await app.page(userId, { section: 'history', limit: 97, cursor });
      assert.deepEqual(page.partial, []);
      assert.equal(page.active, 1);
      for (const row of page.items) {
        assert.ok(!seen.has(row.id));
        seen.add(row.id);
      }
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(seen.size, sourceLimit * 3 + 1);
    assert.deepEqual(
      result.items.map((row) => row.sourceId),
      ['old'],
    );
  });
});
