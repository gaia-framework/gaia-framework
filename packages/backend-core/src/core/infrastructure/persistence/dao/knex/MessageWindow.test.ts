import { KnexConversationRecallCanonicalRepository } from '../../repositories/conversation-recall/KnexConversationRecallCanonicalRepository.js';
import assert from 'node:assert/strict';
import knex, { type Knex } from 'knex';
import { selectConversationEvidence } from '../../../../domain/services/conversation-recall/ConversationRecallPolicy.js';
import { readMessageWindow } from './MessageWindow.js';
import { KnexConversationParticipantStateDao } from './KnexConversationParticipantStateDao.js';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import type { PageQuery } from '../../../../domain/models/messages/MessagePage.js';
import * as pins from '../../db/knex/migrations/conversations/20261222001000_conversation_pins.js';
import * as sources from '../../db/knex/migrations/conversations/20261222002000_conversation_sources.js';
import { checkConversationChoice, readConversationSources, recordConversationSources } from './ConversationSources.js';

async function database() {
  const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  for (const sql of [
    'create table conversations (id text primary key, userId text, title text, purpose text, sourceServiceUserId text, createdAt datetime default 100, lastActivityAt datetime, fresh integer default 0, assistantId text, projectId text)',
    'create table projects (id text primary key, userId text, memoryMode text)',
    'create table conversation_participants (conversationId text, userId text, participantType text)',
    'create table conversation_participant_state (conversationId text, userId text, lastReadMessageSequence integer, summaryVersion integer default 0, updatedAt datetime, primary key (conversationId, userId))',
    'create table messages (id text primary key, conversationId text, sequence integer, timestamp datetime, role text, content json, unique (conversationId, sequence))',
    'create table runs (id text primary key, conversationId text, userId text, resultMessageId text, triggerMessageId text, status text, origin text, subagentId text, completedAt datetime)',
    'create table conversation_recall_preferences (userId text primary key, enabled integer)',
  ]) await db.raw(sql);
  await db('conversation_participant_state').insert({ conversationId: 'atlas', userId: 'owner', lastReadMessageSequence: 7 });
  await pins.up(db);
  await sources.up(db);
  for (const id of ['atlas', 'other']) {
    await db('conversations').insert({ id, userId: 'owner', purpose: 'chat', title: id });
    await db('conversation_participants').insert({ conversationId: id, userId: 'owner', participantType: 'user' });
  }
  return db;
}

function seed(db: Knex, count: number) {
  return db.raw(`with recursive timeline(i) as (select 1 union all select i+1 from timeline where i < ?)
    insert into messages(id,conversationId,sequence,timestamp,role,content)
    select 'm'||i,'atlas',i,1577836800000+i*1800000, 'user', '[{"type":"text","text":"Checklist"}]' from timeline`, [count]);
}

describe('Conversation window and personal pin invariants', function () {
  let db: Knex;
  beforeEach(async () => { db = await database(); });
  afterEach(async () => { await db.destroy(); });

  function page(query: Partial<PageQuery> = {}, conversationId = 'atlas', userId = 'owner') {
    return readMessageWindow(db, conversationId, userId, { limit: 50, ...query }, row => ({
      id: String(row.id), role: 'user', content: [], sequence: Number(row.sequence),
    }), { defaultEnabled: true });
  }

  it('walks 100,000 messages across five simulated years without repeating or dropping a row', async function () {
    this.timeout(60000);
    await seed(db, 100000);
    let batch = await page({ limit: 100 });
    assert.equal(batch.atLatest, true);
    assert.equal(batch.latestMessageSequence, 100000);
    let expected = 100000;
    for (;;) {
      for (const row of [...batch.messages].reverse()) assert.equal(row.sequence, expected--);
      if (!batch.olderCursor) break;
      batch = await page({ limit: 100, before: batch.olderCursor });
      assert.equal(batch.atLatest, false);
    }
    assert.equal(expected, 0);
    const middle = await page({ aroundMessageId: 'm50000' });
    assert.equal(middle.messages[25].id, 'm50000');
    assert.equal((await page({ after: middle.newerCursor! })).messages[0].sequence, 50025);
    assert.equal((await page({ before: middle.olderCursor! })).messages.at(-1)?.sequence, 49974);
  });

  it('bounds the final read to the selected sequence range even across gaps', async () => {
    await seed(db, 100);
    await db('messages').where('sequence', 99).delete();
    const reads: { sql: string; bindings: unknown[] }[] = [];
    db.on('query', query => {
      if (/select \* from .messages. where/i.test(query.sql)) reads.push(query);
    });

    const result = await page({ limit: 3 });
    assert.deepEqual(result.messages.map(message => message.sequence), [97, 98, 100]);
    assert.equal(reads.length, 1);
    assert.match(reads[0].sql, /sequence. between \? and \?/i);
    assert.deepEqual(reads[0].bindings.slice(-2), [97, 100]);
  });

  it('rejects cross-chat, wrong direction, expired, shifted and wrong projection boundaries', async () => {
    await seed(db, 51);
    const before = (await page()).olderCursor!;
    await assert.rejects(page({ before }, 'other'), { statusCode: 409 });
    await assert.rejects(page({ after: before }), { statusCode: 409 });
    await assert.rejects(page({ before, includeIntermediate: 'true' }), { statusCode: 409 });
    await assert.rejects(page({}, 'atlas', 'stranger'), { statusCode: 404 });
    await db('messages').where({ id: 'm2' }).update({ sequence: 52 });
    await assert.rejects(page({ before }), { statusCode: 409 });
    await db('messages').where({ id: 'm2' }).delete();
    await assert.rejects(page({ before }), { statusCode: 409 });
    await assert.rejects(page({ aroundMessageId: 'm2' }), { statusCode: 404 });
  });

  it('handles empty, singleton, unsequenced and oversized anchors', async () => {
    assert.equal((await page()).messages.length, 0);
    await seed(db, 1);
    assert.equal((await page()).olderCursor, null);
    await db('messages').insert({ id: 'legacy', conversationId: 'atlas', role: 'assistant', timestamp: 0, content: '[]' });
    assert.deepEqual((await page()).messages.map(item => item.id), ['legacy', 'm1']);
    await db('messages').where({ id: 'm1' }).update({ content: 'x'.repeat(2200000) });
    const anchor = await page({ aroundMessageId: 'm1' });
    assert.equal(anchor.messages.length, 1);
    assert.equal((await page({ before: anchor.olderCursor! })).messages[0].id, 'legacy');
  });

  it('serializes duplicate requests, rejects a stale inverse and leaves read progress alone on rollback', async () => {
    const dao = new KnexConversationParticipantStateDao({} as LoggerService, db);
    const pin = { userId: 'owner', conversationId: 'atlas', pinned: true, pinRevision: 0 };
    const outcomes = await Promise.all(Array.from({ length: 8 }, () => dao.setConversationPin(pin)));
    assert.equal(outcomes.filter(x => x === 'changed').length, 1);
    assert.equal(await dao.setConversationPin({ ...pin, pinned: false }), 'conflict');
    assert.equal(await dao.setConversationPin({ ...pin, userId: 'stranger' }), 'missing');
    assert.equal(await dao.setConversationPin({ ...pin, pinned: false, pinRevision: 1 }), 'changed');
    const row = await dao.getState('atlas', 'owner');
    assert.equal(row?.pinRevision, 2);
    assert.equal(row?.summaryVersion, 2);
    await sources.down(db);
    await pins.down(db);
    assert.equal((await db('conversation_participant_state').first()).lastReadMessageSequence, 7);
  });

  it('selects before limiting, uses the requested local day and keeps corrections, projects and Assistants distinct', async () => {
    const dao = new KnexConversationRecallCanonicalRepository(db, {
      count: text => text.length, truncate: (text, length) => text.slice(0, length),
    });
    const start = new Date('2025-03-09T00:00:00-05:00');
    const end = new Date('2025-03-09T23:59:59.999-04:00');
    const query = {
      continuationRun: 'turn', continuationFrom: 'other', userId: 'owner', limit: 1, defaultEnabled: true,
    };
    await db('runs').insert({ id: 'turn', conversationId: 'other', userId: 'owner', origin: 'interactive' });
    await db('projects').insert({ id: 'private', userId: 'owner', memoryMode: 'project-only' });
    for (const [id, options] of Object.entries({
      orchid: {}, restricted: { projectId: 'private' }, assistant: { assistantId: 'assistant' },
      fresh: { fresh: true }, worker: { purpose: 'subagent' },
    })) {
      await db('conversations').insert({ id, userId: 'owner', title: 'Release', purpose: 'chat', ...options });
      await db('conversation_participants').insert({ userId: 'owner', conversationId: id, participantType: 'user' });
    }
    const insert = (conversationId: string, text: string, time: number, sequence = 1) =>
      db('messages').insert({ id: conversationId + sequence, role: 'user', sequence, conversationId,
        content: JSON.stringify([{ type: 'text', text }]), timestamp: time });
    await insert('atlas', 'Originally Friday', start.valueOf());
    await insert('atlas', 'Correction, Thursday', end.valueOf(), 2);
    await insert('atlas', 'A later change', end.valueOf() + 1, 3);
    await insert('orchid', 'Also releasing this week', start.valueOf() + 1);
    for (const id of ['restricted', 'assistant', 'fresh', 'worker', 'other']) await insert(id, 'Excluded', end.valueOf() + 2);
    const first = await dao.getRecentConversations({ ...query, dateFrom: start, dateTo: end });
    assert.deepEqual(first.conversations[0]?.evidence?.map(row => row.text), ['Correction, Thursday', 'Originally Friday']);
    assert(first.nextCursor);
    const next = await dao.getRecentConversations({ ...query, dateFrom: start, dateTo: end, cursor: first.nextCursor });
    assert.equal(next.conversations[0].conversationId, 'orchid');
    const matches = await dao.getRecentConversations({ ...query, limit: 5 });
    assert.deepEqual(matches.conversations.map(item => item.conversationId), ['atlas', 'orchid']);
    assert.equal(matches.conversations[0].evidence?.[0].text, 'A later change');
    await db('runs').update({ origin: 'schedule' });
    assert.equal((await dao.getRecentConversations(query)).conversations.length, 0);
  });

  async function seedAnswer() {
    await seed(db, 1);
    const origin = { conversationId: 'other', userId: 'owner', runId: 'run' };
    const answer = { id: 'answer', conversationId: 'other', sequence: 1, role: 'assistant', content: '[]' };
    await db('messages').insert(answer);
    await db('runs').insert({ id: 'run', userId: 'owner', conversationId: 'other',
      origin: 'interactive', status: 'completed', resultMessageId: 'answer' });
    await recordConversationSources(db, origin, [{ conversationId: 'atlas', messageId: 'm1', text: 'Checklist' }]);
    return { origin, answer };
  }

  it('keeps topic hints bound to the active user turn and demotes an isolated request for a recap', async () => {
    await seedAnswer();
    const repository = new KnexConversationRecallCanonicalRepository(db, {
      count: text => text.length, truncate: (text, length) => text.slice(0, length),
    });
    const origin = { conversationId: 'current', userId: 'owner', runId: 'active' };
    await db('conversations').insert({ id: 'current', userId: 'owner', purpose: 'chat' });
    await db('conversation_participants').insert({ conversationId: 'current', userId: 'owner', participantType: 'user' });
    const content = JSON.stringify([{ type: 'text', text: 'Summarize both Reef-109 releases.' }]);
    await db('messages').insert([
      { id: 'request', sequence: 0, role: 'user', conversationId: 'other', content },
      { id: 'now', sequence: 1, role: 'user', conversationId: 'current', content },
    ]);
    await db('runs').where({ id: 'run' }).update({ triggerMessageId: 'request' });
    await db('runs').insert({ id: 'active', userId: 'owner', conversationId: 'current',
      origin: 'interactive', triggerMessageId: 'now' });
    assert.equal(await repository.getRecallTopic(origin), 'reef-109');
    assert.equal(await repository.getRecallTopic({ ...origin, userId: 'someone' }), undefined);
    assert.equal(await repository.getRecallTopic({ ...origin, conversationId: 'other' }), undefined);
    const result = await repository.getOriginalEvidence({
      ...origin, defaultEnabled: true, replies: [{ conversationId: 'other', answerIds: [], promptIds: ['request'] }],
    });
    assert.deepEqual([...result.recapIds], ['request']);
    assert.deepEqual(result.statements, []);
    await db('conversations').where({ id: 'current' }).update({ fresh: true });
    assert.equal(await repository.getRecallTopic(origin), undefined);
  });

  it('rechecks original evidence, including scope, ownership, date, corrections and Fresh', async () => {
    await seedAnswer();
    const repository = new KnexConversationRecallCanonicalRepository(db, {
      count: text => text.length, truncate: (text, length) => text.slice(0, length),
    });
    const origin = { conversationId: 'current', userId: 'owner', runId: 'active' };
    await db('conversations').insert({ id: 'current', userId: 'owner', purpose: 'chat' });
    await db('conversation_participants').insert({ conversationId: 'current', userId: 'owner', participantType: 'user' });
    await db('runs').insert({ id: 'active', userId: 'owner', conversationId: 'current', origin: 'interactive' });
    const lookup = { ...origin, defaultEnabled: true, replies: [{ conversationId: 'other', answerIds: ['answer'] }] };
    const result = await repository.getOriginalEvidence(lookup);
    assert.deepEqual([...result.recapIds], ['answer']);
    assert.equal(result.statements[0]?.messages[0]?.messageId, 'm1');
    for (const extra of [
      { userId: 'visitor' }, { runId: 'run' }, { dateFrom: new Date('2021-01-01T00:00:00Z') },
      { defaultEnabled: false }, { replies: [{ conversationId: 'other', answerIds: ['unknown'] }] },
    ]) assert.deepEqual((await repository.getOriginalEvidence({ ...lookup, ...extra })).statements, []);
    for (const id of ['current', 'other', 'atlas']) {
      const change = (values: object) => db('conversations').where({ id }).update(values);
      await change({ fresh: true });
      assert.deepEqual((await repository.getOriginalEvidence(lookup)).statements, []);
      await change({ fresh: false, assistantId: 'unrelated' });
      assert.deepEqual((await repository.getOriginalEvidence(lookup)).statements, []);
      await change({ assistantId: null });
    }
    await db('messages').insert({ id: 'later', sequence: 2, role: 'user', conversationId: 'atlas', content: '[]' });
    assert.deepEqual((await repository.getOriginalEvidence(lookup)).statements, []);
  });

  it('links a short answer to the earlier observed decision instead of unrelated recent turns', async () => {
    const { origin } = await seedAnswer();
    const content = (text: string) => JSON.stringify([{ type: 'text', text }]);
    const conversationId = 'launch';
    await db('conversations').insert({ id: conversationId, userId: 'owner', purpose: 'chat', title: 'Launch' });
    await db('conversation_participants').insert({ conversationId, userId: 'owner', participantType: 'user' });
    const messages = [
      { role: 'user', messageId: 'decision', sequence: 1, text: 'We chose cedar for the practice launch.' },
      { role: 'assistant', messageId: 'echo', sequence: 2, text: 'Cedar was the original choice.' },
      { role: 'user', messageId: 'other-turn', sequence: 3, text: 'Run the panel check.' },
      { role: 'assistant', messageId: 'receipt', sequence: 4, text: 'Complete.' },
    ];
    await db('messages').insert(messages.map(row => ({
      conversationId, id: row.messageId, content: content(row.text), role: row.role, sequence: row.sequence,
    })));
    const observed = selectConversationEvidence([{ conversationId, topic: 'Launch', messages }]);
    await recordConversationSources(db, origin, observed);
    const links = async () => (await readConversationSources(db, { ...origin, defaultEnabled: true })).get('run') ?? [];
    await db('messages').where({ id: 'answer' }).update({ content: content('Cedar.') });
    assert.deepEqual((await links()).map(source => source.messageId), ['decision']);
    await db('conversations').where({ id: 'atlas' }).update({ title: 'Launch' });
    await db('messages').where({ id: 'answer' }).update({ content: content('Cedar was the material chosen.') });
    assert.deepEqual((await links()).map(source => source.messageId), ['decision']);
    await db('messages').where({ id: 'answer' }).update({ content: content('Do you mean cedar or the other topic?') });
    assert.equal((await links()).length, 2);
    await db('messages').where({ id: 'answer' }).update({ content: content('Hablamos de madera.') });
    assert.equal((await links()).length, 2);
    await db('messages').where({ id: 'answer' }).update({ content: content('The panel check.') });
    assert.equal((await links())[0].messageId, 'other-turn');
    await db('conversations').where({ id: conversationId }).update({ fresh: true });
    assert.ok(!(await links()).some(link => link.conversationId === conversationId));
  });

  it('prefers the observed original to an adjacent echo even across lookups, preserving genuinely new replies', async () => {
    const { origin } = await seedAnswer();
    const content = (text: string) => JSON.stringify([{ type: 'text', text }]);
    const messages = [
      { role: 'user', messageId: 'm1', sequence: 1, text: 'We chose cedar for the launch.' },
      { role: 'assistant', messageId: 'echo', sequence: 2, text: 'Cedar was the original choice. Supplier is Juniper.' },
    ];
    await db('messages').where({ id: 'm1' }).update({ content: content(messages[0].text) });
    await db('messages').insert({ conversationId: 'atlas', id: 'echo', role: 'assistant', sequence: 2,
      content: content(messages[1].text) });
    const link = async (text: string) => {
      await db('messages').where({ id: 'answer' }).update({ content: content(text) });
      return (await readConversationSources(db, { ...origin, defaultEnabled: true })).get('run')?.[0]?.messageId;
    };
    const lookup = async () => recordConversationSources(db, origin,
      selectConversationEvidence([{ conversationId: 'atlas', messages }], 'original choice'));
    await db('conversation_answer_sources').del();
    await lookup();
    assert.equal(await link('Cedar.'), 'm1');
    assert.equal(await link('Juniper'), 'echo');

    await db('conversation_answer_sources').del();
    await recordConversationSources(db, origin, [{ conversationId: 'atlas', messageId: 'm1', text: messages[0].text }]);
    await db('conversation_answer_sources').update({ observedAt: new Date(1000) });
    await lookup();
    assert.equal(await link('Cedar'), 'm1');
    assert.equal(await link('Juniper'), 'echo');

    await db('conversation_answer_sources').del();
    messages[0].text = 'Did we choose cedar?';
    await db('messages').where({ id: 'm1' }).update({ content: content(messages[0].text) });
    await lookup();
    assert.equal(await link('Cedar'), 'echo');
  });

  it('drops an unrelated third source only when two original chats clearly support the answer', async () => {
    const { origin } = await seedAnswer();
    const content = (text: string) => JSON.stringify([{ type: 'text', text }]);
    for (const [id, text] of [['first', 'Windows installer signed'], ['second', 'Tablet package tested']]) {
      await db('conversations').insert({ id, userId: 'owner', purpose: 'chat', title: id });
      await db('conversation_participants').insert({ conversationId: id, userId: 'owner', participantType: 'user' });
      await db('messages').insert({ id, sequence: 1, role: 'user', conversationId: id, content: content(text) });
      await recordConversationSources(db, origin, [{ conversationId: id, messageId: id, text }]);
    }
    const links = async () => (await readConversationSources(db, { ...origin, defaultEnabled: true })).get('run') ?? [];
    assert.equal((await links()).length, 3);
    await db('messages').where({ id: 'answer' }).update({ content: content('Windows installer and tablet package') });
    assert.deepEqual((await links()).map(row => row.conversationId).sort(), ['first', 'second']);
  });

  it('anchors a numeric answer to the statement with the exact value, not another chat sharing an identifier', async () => {
    const { origin } = await seedAnswer();
    const content = (text: string) => JSON.stringify([{ type: 'text', text }]);
    for (const [id, value] of [['dock', '472'], ['budget', '4720']]) {
      const text = 'Port-12 ' + id + ' updated to ' + value;
      await db('conversations').insert({ id, userId: 'owner', purpose: 'chat', title: id });
      await db('conversation_participants').insert({ conversationId: id, userId: 'owner', participantType: 'user' });
      await db('messages').insert({ id, sequence: 1, role: 'user', conversationId: id, content: content(text) });
      await recordConversationSources(db, origin, [{ conversationId: id, messageId: id, text }]);
    }
    await db('messages').where({ id: 'answer' }).update({ content: content(' 472 ') });
    const sources = await readConversationSources(db, { ...origin, defaultEnabled: true });
    assert.deepEqual(sources.get('run')?.map(row => row.conversationId), ['dock']);
  });

  it('links a correction only when observed and supported by the completed answer', async () => {
    const { origin } = await seedAnswer();
    const content = (text: string) => JSON.stringify([{ type: 'text', text }]);
    const edit = (id: string, text: string) => db('messages').where({ id }).update({ content: content(text) });
    await db('conversation_answer_sources').del();
    await edit('m1', 'The meeting place is Juniper Lodge.');
    await db('messages').insert({ id: 'm2', conversationId: 'atlas', role: 'user',
      sequence: 2, content: content('We moved to Harbor Inn instead.') });
    await recordConversationSources(db, origin, [{ conversationId: 'atlas', messageId: 'm1',
      text: 'The meeting place is Juniper Lodge.', following: { messageId: 'm2', text: 'We moved to Harbor Inn instead.' } }]);
    const source = async () => (await readConversationSources(db, { ...origin, defaultEnabled: true })).get('run')?.[0];
    await edit('answer', 'Harbor Inn.');
    assert.equal((await source())?.messageId, 'm2');
    await edit('answer', 'Juniper Lodge.');
    assert.equal((await source())?.messageId, 'm1');
    await edit('answer', 'En la charla “Juniper Lodge” dijimos “We moved to Harbor Inn instead.”');
    assert.equal((await source())?.messageId, 'm2');
    await db('conversations').where({ id: 'atlas' }).update({ title: 'Juniper Lodge' });
    await edit('answer', 'El nuevo sitio, según el chat “Juniper Lodge”, queda cerca del puerto.');
    assert.equal((await source())?.messageId, 'm2');
    await edit('answer', 'Confirmado el cambio de hotel.');
    assert.equal((await source())?.messageId, 'm2');
    await edit('m2', 'The reservation changed again.');
    assert.equal(await source(), undefined);
  });

  it('recovers a legacy reply time only from its own completed run for history, sources and previews', async () => {
    const { origin } = await seedAnswer();
    const lookup = async () => (await readConversationSources(db, { ...origin, defaultEnabled: true })).get('run')?.[0];
    const preview = async () => (await page({ sourceConversationId: 'other', answerMessageId: 'answer', aroundMessageId: 'm1' })).messages[0];
    const repository = new KnexConversationRecallCanonicalRepository(db, {
      count: text => text.length, truncate: (text, length) => text.slice(0, length),
    });
    const history = async () => (await repository.getConversationHistory({
      conversationId: 'atlas', userId: 'owner', defaultEnabled: true, maxMessages: 2, maximumTokens: 100,
    }))?.messages[0];
    const message = () => db('messages').where({ id: 'm1' });
    await message().update({ role: 'assistant', timestamp: null });
    const completedAt = '2026-11-01 12:12:01';
    const receipt = {
      id: 'source-run', conversationId: 'atlas', userId: 'owner', resultMessageId: 'm1', status: 'completed', completedAt,
    };
    for (const changed of [{ userId: 'wrong' }, { conversationId: 'other' }, { status: 'running' }, { completedAt: null }]) {
      await db('runs').insert({ ...receipt, ...changed });
      assert.equal((await history())?.text, 'Checklist');
      assert.equal(Object.hasOwn((await history())!, 'createdAt'), false);
      assert.equal(Object.hasOwn((await lookup())!, 'timestamp'), false);
      assert.equal((await preview()).timestamp, undefined);
      await db('runs').where({ id: receipt.id }).delete();
    }
    await db('runs').insert(receipt);
    const expected = '2026-11-01T12:12:01.000Z';
    assert.equal((await history())?.createdAt?.toISOString(), expected);
    assert.equal((await lookup())?.timestamp, expected);
    assert.equal((await preview()).timestamp?.toISOString(), expected);
    assert.equal((await message().first()).timestamp, null);
    await db('runs').insert({ ...receipt, id: 'ambiguous' });
    assert.equal((await lookup())?.timestamp, undefined);
    const explicit = new Date('2026-11-01T12:11:59.550Z');
    await message().update({ timestamp: explicit });
    assert.equal((await history())?.createdAt?.toISOString(), explicit.toISOString());
    assert.equal((await lookup())?.timestamp, explicit.toISOString());
  });

  it('delivers Run sources only for a completed interactive answer still present in its own chat', async () => {
    const { origin } = await seedAnswer();
    const lookup = () => readConversationSources(db, { ...origin, defaultEnabled: true });
    assert.equal((await lookup()).get('run')?.[0].messageId, 'm1');
    for (const change of [{ status: 'running' }, { origin: 'schedule' }, { subagentId: 'child' }]) {
      await db('runs').update(change);
      assert.equal((await lookup()).size, 0);
      await db('runs').update({ status: 'completed', origin: 'interactive', subagentId: null });
    }
    const answer = () => db('messages').where({ id: 'answer' });
    await answer().update({ role: 'user' });
    assert.equal((await lookup()).size, 0);
    await answer().update({ role: 'assistant', conversationId: 'atlas', sequence: 2 });
    assert.equal((await lookup()).size, 0);
    await answer().delete();
    assert.equal((await lookup()).size, 0);
  });

  it('rejects topic choices from background Runs, service chats or withdrawn participants', async () => {
    const { origin, answer } = await seedAnswer();
    await db('messages').insert({ ...answer, id: 'reply', role: 'user', sequence: 2 });
    await db('runs').insert({ id: 'follow', userId: 'owner', conversationId: 'other',
      origin: 'interactive', triggerMessageId: 'reply', status: 'running' });
    const choice = () => checkConversationChoice(db, { ...origin, runId: 'follow' }, 'atlas', true);
    assert(await choice());
    const run = () => db('runs').where({ id: 'follow' });
    await run().update({ origin: 'schedule' });
    assert(!await choice());
    await run().update({ origin: 'interactive', subagentId: 'child' });
    assert(!await choice());
    await run().update({ subagentId: null });
    for (const id of ['atlas', 'other']) {
      await db('conversations').where({ id }).update({ sourceServiceUserId: 'bot' });
      assert(!await choice());
      await db('conversations').where({ id }).update({ sourceServiceUserId: null });
      await db('conversation_participants').where({ conversationId: id }).delete();
      assert(!await choice());
      await db('conversation_participants').insert({ conversationId: id, userId: 'owner', participantType: 'user' });
      assert(await choice());
    }
  });

  it('revokes evidence on permission, Fresh, owner, project, assistant, correction and deletion changes', async () => {
    const { origin, answer } = await seedAnswer();
    const preview = () => page({ sourceConversationId: 'other', answerMessageId: 'answer', aroundMessageId: 'm1' });
    assert.equal((await preview()).messages[0].id, 'm1');
    assert.equal((await page({}, 'other')).messages[0].conversationSources?.[0].conversationId, 'atlas');
    await db('messages').insert({ ...answer, id: 'reply', role: 'user', sequence: 2 });
    await db('runs').insert({ id: 'follow', userId: 'owner', conversationId: 'other',
      origin: 'interactive', triggerMessageId: 'reply', status: 'running' });
    const follow = { ...origin, runId: 'follow' };
    assert(await checkConversationChoice(db, follow, 'atlas', true));
    assert(!await checkConversationChoice(db, follow, 'atlas', true, new Date(Date.now() + 901000)));
    await db('messages').insert({ ...answer, id: 'new', conversationId: 'atlas', sequence: 2 });
    assert(!await checkConversationChoice(db, follow, 'atlas', true));
    for (const change of [{ fresh: 1 }, { userId: 'someone' }, { projectId: 'private' }, { assistantId: 'helper' }]) {
      await db('conversations').where({ id: 'other' }).update(change);
      await assert.rejects(preview(), { statusCode: 404 });
      await db('conversations').where({ id: 'other' }).update({ fresh: 0, userId: 'owner', projectId: null, assistantId: null });
    }
    await db('conversation_recall_preferences').insert({ userId: 'owner', enabled: false });
    await assert.rejects(preview(), { statusCode: 404 });
    await db('conversation_recall_preferences').update({ enabled: true });
    await db('messages').where({ id: 'm1' }).update({ content: '[]' });
    await assert.rejects(preview(), { statusCode: 404 });
    await db('messages').where({ id: 'm1' }).delete();
    assert.equal((await db('conversation_answer_sources')).length, 0);
  });
});
