import 'reflect-metadata';
import assert from 'node:assert/strict';
import knex, { type Knex } from 'knex';
import { KnexRunWorkReader } from './KnexRunWorkReader.js';
import type { WorkRun } from '../../../../application/services/runs/RunWorkReader.js';

describe('Private interactive work projection', () => {
  let db: Knex;
  const userId = 'owner';
  const at = new Date('2026-11-09T09:00Z');
  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    for (const [table, fields] of Object.entries({
      conversations: 'id title userId fresh purpose projectId assistantId',
      conversation_participants: 'conversationId userId participantType',
      conversation_recall_preferences: 'userId enabled',
      runs: 'id userId origin conversationId status statusDetail projectId parentRunId updatedAt',
      run_execution_snapshots: 'runId payload',
      tool_invocations: 'runId functionName',
    }))
      await db.schema.createTable(table, (t) => {
        for (const field of fields.split(' ')) {
          if (['fresh', 'enabled', 'updatedAt'].includes(field)) t.integer(field);
          else t.text(field);
        }
      });
  });
  afterEach(async () => {
    await db.destroy();
  });

  async function insert(id: string, source: object = {}, scope: object = {}, run: object = {}) {
    const conversationId = id + '-chat';
    const chat = {
      userId,
      id: conversationId,
      purpose: 'chat',
      fresh: false,
      title: 'Review ' + id,
      ...source,
    };
    await db('conversations').insert(chat);
    await db('conversation_participants').insert({ conversationId, userId, participantType: 'user' });
    await db('runs').insert({ id, userId, conversationId, updatedAt: at, status: 'running', ...run });
    await db('run_execution_snapshots').insert({
      runId: id,
      payload: JSON.stringify({
        conversationSnapshot: chat,
        voice: { sessionId: 'secret' },
        instructions: 'secret',
        contextScope: { version: 1, mode: 'default', projectId: null, ...scope },
      }),
    });
    return conversationId;
  }
  async function list(completedSince?: Date) {
    const rows: WorkRun[] = [];
    const reader = new KnexRunWorkReader(db);
    for await (const batch of reader.interactive(userId, {
      runId: 'now',
      conversationId: 'now-chat',
      completedSince,
    }))
      rows.push(...batch);
    return rows;
  }
  it('restricts both source and admission and excludes automation, children, Fresh and current run', async () => {
    await insert('now');
    await insert('fresh', { fresh: true });
    await insert('hidden', {}, { fresh: true });
    await insert('project', { projectId: 'p' });
    await insert('moved', {}, { projectId: 'p', mode: 'project-only' });
    await insert('assistant', { assistantId: 'a' });
    await insert('external', { userId: 'other' });
    await insert('child', {}, {}, { parentRunId: 'now' });
    await insert('scheduler', {}, {}, { origin: 'schedule' });
    const conversationId = await insert('approval', {}, {}, { statusDetail: 'waiting_for_approval' });
    const rows = await list();
    assert.deepEqual(
      rows.map((r) => r.id),
      ['approval'],
    );
    assert.equal(rows[0].sameCall, true);
    assert.equal(rows[0].statusDetail, 'waiting_for_approval');
    assert(!JSON.stringify(rows).includes('secret'));
    await db('conversation_participants').insert({
      conversationId,
      userId: 'other',
      participantType: 'user',
    });
    assert.deepEqual(await list(), []);
    assert.deepEqual(await new KnexRunWorkReader(db).privateChats(userId, [conversationId]), []);
  });
  it('limits history to recent work and respects recall withdrawal', async () => {
    await insert('now');
    await insert('work', {}, {}, { status: 'completed' });
    await insert('lookup', {}, {}, { status: 'completed' });
    await db('tool_invocations').insert([
      { runId: 'work', functionName: 'render' },
      { runId: 'lookup', functionName: 'find_work' },
    ]);
    assert.deepEqual(await list(), []);
    assert.deepEqual(await list(new Date(at.getTime() + 1)), []);
    assert.deepEqual(
      (await list(at)).map((r) => r.id),
      ['work'],
    );
    await db('conversation_recall_preferences').insert({ userId, enabled: false });
    assert.deepEqual(await list(at), []);
  });
});
