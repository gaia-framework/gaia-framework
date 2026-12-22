import assert from 'node:assert/strict';
import knex, { type Knex } from 'knex';
import httpMocks from 'node-mocks-http';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { InteractiveStateAppService } from '../../../../../application/services/messages/InteractiveStateAppService.js';
import { up as createParticipants } from '../../../../persistence/db/knex/migrations/conversations/20260412131000_create_conversation_participants_and_state_tables.js';
import { up as createMessages } from '../../../../persistence/db/knex/migrations/messages/20250623010752_create_messages_table.js';
import { up, down } from '../../../../persistence/db/knex/migrations/messages/20261219000100_interactive_answer_state.js';
import { KnexInteractiveStateRepository } from '../../../../persistence/repositories/messages/KnexInteractiveStateRepository.js';
import { InteractiveStateController } from './InteractiveStateController.js';

const params = {
  conversationId: 'chat',
  messageId: '67658732-5038-4124-846d-c67a1061d390',
  invocationId: 'first',
};
const result = {
  version: 2,
  nodes: [
    { id: 'days', kind: 'slider', value: '5|1|9|2', items: [] },
    { id: 'checked', kind: 'checkbox', value: 'false', items: [] },
    { id: 'pick', kind: 'select', value: 'A', items: [{ value: 'A' }, { value: 'A' }] },
    { id: 'city', kind: 'options', value: 'Tokyo', items: [{ value: 'Tokyo' }] },
    { id: 'pack', kind: 'checklist', value: '', items: [{}, {}, {}] },
    { id: 'private', kind: 'input', value: '', items: [] },
    { id: 'birthday', kind: 'date', value: '', items: [] },
  ],
};
const item = {
  type: 'tool_invocation', toolId: 'interactiveAnswers', functionName: 'present_ui',
  toolInvocationId: 'first', status: 'completed', displayResult: { value: result },
};
const content = JSON.stringify([
  item,
  { ...item, toolInvocationId: 'next', displayResult: { value: { ...result, revises: 'previous' } } },
  { ...item, toolInvocationId: 'legacy', displayResult: { value: {
    version: 1, sections: [{ kind: 'checklist', items: [{}, {}] }],
  } } },
]);
const values = { days: '3', checked: 'true', pick: '1', city: '0', pack: '010' };

describe('interactive answer state through the HTTP controller and SQLite', () => {
  let db: Knex;
  let controller: InteractiveStateController;

  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.raw('PRAGMA foreign_keys = ON');
    await db.schema.createTable('users', table => table.string('id').primary());
    await db.schema.createTable('conversations', table => {
      table.string('id').primary();
      table.string('purpose');
      table.string('userId');
    });
    await createParticipants(db);
    await createMessages(db);
    await up(db);
    await db('users').insert({ id: 'owner' });
    await db('conversations').insert({ id: 'chat', userId: 'owner', purpose: 'chat' });
    await db('conversation_participants').insert({ userId: 'owner', conversationId: 'chat' });
    await db('messages').insert({ id: params.messageId, role: 'assistant', conversationId: 'chat', content });

    controller = new InteractiveStateController(new InteractiveStateAppService(new KnexInteractiveStateRepository(db)));
  });

  afterEach(async () => {
    await down(db);
    await db.destroy();
  });

  async function request(body?: object, path: Partial<typeof params> = {}, userId = 'owner') {
    const req = httpMocks.createRequest<AuthenticatedRequest>({
      method: body ? 'PUT' : 'GET', userId, body, params: { ...params, ...path },
    });
    const res = httpMocks.createResponse();
    await controller.handle(req, res);
    assert.equal(res.getHeader('Cache-Control'), 'private, no-store');
    return { status: res.statusCode, data: res._getJSONData() };
  }

  it('restores private selections by invocation, resets and leaves message history untouched', async () => {
    const initial = { revision: 0, values: {} };
    assert.deepEqual((await request()).data, initial);
    assert.deepEqual(await request({ revision: 0, values }), { status: 200, data: { revision: 1, values } });
    assert.deepEqual((await request()).data, { revision: 1, values });
    assert.deepEqual((await request(undefined, { invocationId: 'next' })).data, initial);
    assert.equal((await request({ revision: 0, values: { section0: '11' } }, { invocationId: 'legacy' })).status, 200);
    assert.deepEqual((await request({ revision: 1, values: {} })).data, { revision: 2, values: {} });
    assert.equal((await request({ revision: 1, values })).status, 409);
    assert.equal((await db('messages').first('content')).content, content);
  });

  it('allows exactly one client to create or advance a revision', async () => {
    for (const revision of [0, 1]) {
      const writes = await Promise.all([request({ revision, values }), request({ revision, values: {} })]);
      assert.deepEqual(writes.map(response => response.status).sort(), [200, 409]);
      assert.equal((await request()).data.revision, revision + 1);
    }
  });

  it('hides other accounts and rejects forged, pending, redacted, and non-assistant answers', async () => {
    for (const body of [undefined, { revision: 0, values }]) {
      assert.equal((await request(body, {}, '')).status, 401);
      assert.equal((await request(body, {}, 'other')).status, 404);
      assert.equal((await request(body, { conversationId: 'other' })).status, 404);
      assert.equal((await request(body, { invocationId: 'other' })).status, 404);
      assert.equal((await request(body, { messageId: 'invalid' })).status, 400);
    }
    for (const change of [
      { status: 'started' }, { pendingApproval: {} }, { toolId: 'other' }, { functionName: 'other' },
      { displayResult: { value: result, redactions: {} } },
      { displayResult: { value: result, redactions: [{}] } }, { displayResult: { value: result, collapsed: [{}] } },
    ]) {
      await db('messages').update({ content: JSON.stringify([{ ...item, ...change }]) });
      assert.equal((await request({ revision: 0, values })).status, 404);
    }
    await db('messages').update({ content, role: 'user' });
    assert.equal((await request()).status, 404);
    assert.equal((await db('interactive_answer_state')).length, 0);
  });

  it('rejects private fields, hidden properties and selections outside the actual control bounds', async () => {
    for (const invalid of [
      { private: 'message' }, { birthday: '2026-12-19' }, { arbitrary: '1' }, { constructor: '1' },
      JSON.parse('{"__proto__":"1"}'), { checked: '1' }, { checked: false }, { days: '0' }, { days: '2' },
      { days: '1e0' }, { days: '9'.repeat(33) }, { pack: '1' }, { pack: '0110' }, { pack: '00x' },
      { pick: 'A' }, { pick: '2' }, { city: '-1' }, { city: '00' }, [],
    ]) {
      assert.equal((await request({ revision: 0, values: invalid })).status, 400);
    }
    assert.equal((await request({ revision: -1, values })).status, 400);
    assert.equal((await request({ revision: 0, userId: 'owner', values })).status, 400);
    assert.equal((await db('interactive_answer_state')).length, 0);
  });

  for (const table of ['messages', 'conversations', 'users']) {
    it('removes state when deleting from ' + table, async () => {
      assert.equal((await request({ revision: 0, values })).status, 200);
      await db(table).delete();
      assert.equal((await db('interactive_answer_state')).length, 0);
    });
  }
});
