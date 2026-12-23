import { expect } from 'chai';
import sinon from 'sinon';
import { up as addHistoryIndex, down as dropHistoryIndex } from '../../db/knex/migrations/messages/20261222003000_message_history_exceptions.js';
import { messageHistoryExceptionV1 } from '../../db/knex/PlainTextHistory.js';
import { MessageContextService } from '../../../../domain/services/chat/MessageContextService.js';
import ModelServiceImpl from '../../../../domain/services/models/ModelServiceImpl.js';
import type { Message } from '../../../../domain/models/messages/Message.js';
import { LLMContextWindowExceededError } from '../../../../domain/errors/LLMContextWindowExceededError.js';
import knex, { Knex } from 'knex';
import { KnexMessageDao } from './KnexMessageDao.js';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { up, down } from '../../db/knex/migrations/messages/20250623010752_create_messages_table.js';
import type { ConversationRecallMutationRecorder } from '../../repositories/conversation-recall/KnexConversationRecallMutationRecorder.js';
import { KnexMediaReferenceRecorder, type MediaReferenceRecorder } from '../../repositories/media/KnexMediaReferenceRecorder.js';

import { up as createMedia } from '../../db/knex/migrations/media/20250623010922_create_media_table.js';
import { up as createMediaReferences } from '../../db/knex/migrations/media/20260809000100_create_media_references_table.js';
import assert from 'node:assert/strict';
import { RunExecutionLeaseLostError } from '../../../../domain/errors/RunExecutionLeaseLostError.js';

describe('KnexMessageDao', () => {
  let knexClient: Knex;
  let dao: KnexMessageDao;

  beforeEach(async () => {
    knexClient = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await up(knexClient);
    dao = new KnexMessageDao(createLoggerStub(), knexClient, createRecallRecorderStub(), createMediaReferenceRecorderStub());
  });

  afterEach(async () => {
    await down(knexClient);
    await knexClient.destroy();
  });

  it('selects the same canonical IDs as full admission without transferring the 10k-message prefix', async () => {
    await addHistoryIndex(knexClient);
    await knexClient.raw(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 10000)
      INSERT INTO messages (id, sequence, role, content, conversationId)
      SELECT 'id-'||i, i, CASE WHEN i%2=1 THEN 'user' ELSE 'assistant' END,
        json_array(json_object('type','text','text','Turn '||i||' 🌍')), 'chat' FROM n`);
    const plan = await knexClient.raw('EXPLAIN QUERY PLAN SELECT 1 FROM messages WHERE conversationId = ? AND '
      + messageHistoryExceptionV1(false) + ' LIMIT 1', ['chat']);
    expect(plan[0].detail).to.include('messages_history_exceptions');
    const models = sinon.createStubInstance(ModelServiceImpl);
    const context = new MessageContextService(createLoggerStub(), models, { countInputTokens: () => 71 });
    const latest: Message = { id: 'id-9995', role: 'user', content: [{ type: 'text', text: 'Latest request' }] };
    const canonical = await dao.getMessages('chat');
    const history = [...canonical.filter(item => item.id !== latest.id), latest];
    const rows: number[] = [];
    knexClient.on('query-response', (result: unknown, query: { sql: string }) => {
      if (query.sql.includes('order by `sequence` desc') && Array.isArray(result)) rows.push(result.length);
    });
    const read = (accept: (message: Message) => boolean) => dao.getPlainTextHistory('chat', accept);
    for (const preserveProjection of [true, false]) {
      const options = { preserveProjection, tools: [{ name: 'test' }], settings: { maxTokens: 256 } };
      models.getMaxTokensForModel.resolves(4_096);
      const expected = await context.trimToContextLimit('u', history, 'Instructions', 'model', options);
      const actual = await context.trimPlainTextHistory('u', latest, 'Instructions', 'model', options, read, true);
      expect(actual).to.deep.equal(expected);
      expect(rows.length).to.be.greaterThan(1);
      expect(Math.max(...rows)).to.equal(128);
      expect(rows.reduce((sum, size) => sum + size, 0)).to.be.at.most(expected.length + 128);
      rows.length = 0;
      models.getMaxTokensForModel.resolves(72);
      await assert.rejects(context.trimPlainTextHistory('u', latest, 'Instructions', 'model', options, read),
        LLMContextWindowExceededError);
      expect(rows).to.be.empty;
    }
    await dropHistoryIndex(knexClient);
    expect(await dao.getPlainTextHistory('chat', () => false)).to.deep.equal([]);
  });

  it('falls back before trimming on historical recordings, tool groups, mixed or legacy rows', async () => {
    await addHistoryIndex(knexClient);
    const plain = JSON.stringify([{ type: 'text', text: 'plain' }]);
    await knexClient('messages').insert([1, 2].map(sequence => ({
      id: String(sequence), conversationId: 'chat', role: 'user', sequence, content: plain,
    })));
    const read = () => dao.getPlainTextHistory('chat', () => { throw new Error('called before proving parity'); });
    for (const content of ['audio', 'video', 'tool_invocation', 'image', 'intermediate_text', 'reasoning_text']
      .map(type => JSON.stringify([{ type, text: 'earlier' }]))
      .concat(['[]', '[{}]', 'invalid', '[{"type":"text","text":"hello"},{"type":"video"}]'])) {
      await knexClient('messages').where({ sequence: 1 }).update({ content });
      expect(await read()).to.equal(undefined);
    }
    await knexClient('messages').where({ sequence: 1 }).update({ content: plain, sequence: null });
    expect(await read()).to.equal(undefined);
    await knexClient('messages').whereNull('sequence').update({ sequence: 1 });
    expect((await dao.getPlainTextHistory('chat', () => true))?.map(message => message.id)).to.deep.equal(['1', '2']);
  });

  it('pages canonical visible worker context by exclusive sequence and retrieves the latest assistant update', async () => {
    for (const [index, role] of ['assistant', 'user', 'assistant', 'user'].entries()) {
      await dao.save({ id: `message-${index}`, conversationId: 'worker', role: role as 'user' | 'assistant',
        content: [{ type: 'intermediate_text', text: `Progress ${index}` }] });
    }
    const latest = await dao.getMessages('worker', { limit: 2, includeIntermediate: true });
    const older = await dao.getMessages('worker', { limit: 2, beforeSequence: latest[0].sequence, includeIntermediate: true });
    expect([...older, ...latest].map(message => message.id)).to.deep.equal(['message-0', 'message-1', 'message-2', 'message-3']);
    expect((await dao.getMessages('worker', { limit: 1, role: 'assistant', includeIntermediate: true }))[0].id).to.equal('message-2');
    expect(older[0].content).to.deep.equal([{ type: 'intermediate_text', text: 'Progress 0' }]);
  });

  it('does not let an expired worker win the first durable result-message insert', async () => {
    await knexClient.schema.createTable('run_processing_leases', table => {
      table.string('runId').primary();
      table.string('ownerId').notNullable();
      table.timestamp('expiresAt').notNullable();
    });
    await knexClient('run_processing_leases').insert({
      runId: 'run', ownerId: 'replacement', expiresAt: new Date(Date.now() + 60_000),
    });
    const result = {
      id: '11111111-1111-4111-8111-111111111111', role: 'assistant' as const, conversationId: 'conversation',
      content: [{ type: 'text' as const, text: 'Stale answer' }],
    };

    await assert.rejects(dao.save(result, { runId: 'run', ownerId: 'old-worker' }), RunExecutionLeaseLostError);
    expect(await knexClient('messages')).to.have.length(0);

    const saved = await dao.save({ ...result, content: [{ type: 'text', text: 'Current answer' }] }, {
      runId: 'run', ownerId: 'replacement',
    });
    expect(saved.content).to.deep.equal([{ type: 'text', text: 'Current answer' }]);
    expect(await knexClient('messages')).to.have.length(1);
  });

  async function useRealMediaReferences(recall = createRecallRecorderStub()) {
    await knexClient.schema.createTable('users', table => table.string('id').primary());
    await knexClient('users').insert({ id: 'user-1' });
    await createMedia(knexClient);
    await createMediaReferences(knexClient);
    await knexClient('media').insert({
      id: '11111111-1111-4111-8111-111111111111', userId: 'user-1',
      type: 'image', mimeType: 'image/png', fileName: 'image.png', bucket: 'private',
      key: 'image.png', contentHash: 'a'.repeat(64), fileSize: 4,
      origin: 'tool_output', status: 'ready', referenceState: 'pending_reference',
    });
    dao = new KnexMessageDao(createLoggerStub(), knexClient, recall, new KnexMediaReferenceRecorder());
  }

  it('attaches new-message media atomically and replaces references on content updates', async () => {
    await useRealMediaReferences();
    const saved = await dao.save({
      id: '22222222-2222-4222-8222-222222222222', role: 'assistant', conversationId: 'conversation-1',
      content: [{ type: 'image', mediaId: '11111111-1111-4111-8111-111111111111' }],
    });
    const references = await knexClient('media_references').where({ ownerType: 'message', ownerId: saved.id });
    expect(references).to.have.length(1);
    expect((await knexClient('media').first()).referenceState).to.equal('referenced');

    await dao.updateContent(saved.id!, [{ type: 'text', text: 'Image removed' }]);
    expect(await knexClient('media_references')).to.have.length(0);
  });

  it('keeps the selected mask attached to its source for the life of the user message', async () => {
    await useRealMediaReferences();
    const source = await knexClient('media').first();
    const maskId = '33333333-3333-4333-8333-333333333333';
    await knexClient('media').insert({ ...source, id: maskId, key: 'mask.png', contentHash: 'b'.repeat(64), listedAt: null });
    const content = [{ type: 'image' as const, mediaId: source.id, editMaskMediaId: maskId }];
    const saved = await dao.save({ id: '22222222-2222-4222-8222-222222222222', role: 'user', conversationId: 'conversation-1', content });
    expect((await dao.getMessage(saved.id!))?.content).to.deep.equal(content);
    const refs = knexClient('media_references').where({ ownerType: 'message', ownerId: saved.id });
    expect(await refs.clone().pluck('mediaId')).to.have.members([source.id, maskId]);
    expect(await knexClient('media').where({ id: maskId }).first()).to.include({ listedAt: null, referenceState: 'referenced' });
    await dao.updateContent(saved.id!, []);
    expect(await refs.clone()).to.have.length(0);
  });

  it('rolls back both the new message and media attachment if recall persistence fails', async () => {
    await useRealMediaReferences({ markDirty: async () => { throw new Error('recall unavailable'); } });
    let failure: unknown;
    try {
      await dao.save({
        id: '22222222-2222-4222-8222-222222222222', role: 'assistant', conversationId: 'conversation-1',
        content: [{ type: 'image', mediaId: '11111111-1111-4111-8111-111111111111' }],
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error);
    expect(await knexClient('messages')).to.have.length(0);
    expect(await knexClient('media_references')).to.have.length(0);
    expect((await knexClient('media').first()).referenceState).to.equal('pending_reference');
  });

  it('rejects unavailable media without saving the message', async () => {
    await useRealMediaReferences();
    await knexClient('media').update({ status: 'deletion_pending' });
    let failure: unknown;
    try {
      await dao.save({
        id: '22222222-2222-4222-8222-222222222222', role: 'assistant', conversationId: 'conversation-1',
        content: [{ type: 'image', mediaId: '11111111-1111-4111-8111-111111111111' }],
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error);
    expect(await knexClient('messages')).to.have.length(0);
    expect(await knexClient('media_references')).to.have.length(0);
  });

  it('stores a real insertion timestamp when a reply arrives without one', async () => {
    const started = Date.now();
    const saved = await dao.save({
      id: '00000000-0000-0000-0000-000000000032', conversationId: 'conversation-1',
      role: 'assistant', content: [{ type: 'text', text: 'Acknowledged' }],
    });
    const raw = await knexClient('messages').where({ id: saved.id }).first();
    expect(raw.timestamp).to.be.within(started, Date.now());
    expect(saved.timestamp?.getTime()).to.equal(raw.timestamp);
    expect((await dao.getMessage(saved.id!))?.timestamp?.getTime()).to.equal(raw.timestamp);
  });

  it('maps SQLite epoch timestamps on save, lookup, list, and content update', async () => {
    const timestamp = new Date('2026-09-08T00:16:18.953Z');
    const saved = await dao.save({
      id: '00000000-0000-0000-0000-000000000030', conversationId: 'conversation-1',
      role: 'assistant', content: [{ type: 'text', text: 'Timestamp test' }], timestamp,
    });
    const raw = await knexClient('messages').where({ id: saved.id }).first();
    expect(raw.timestamp).to.equal(timestamp.getTime());

    const results = [
      saved,
      await dao.getMessage(saved.id!),
      ...(await dao.getMessages('conversation-1')),
      await dao.updateContent(saved.id!, [{ type: 'text', text: 'Updated timestamp test' }]),
    ];
    for (const result of results) {
      expect(result?.timestamp).to.be.instanceOf(Date);
      expect(JSON.parse(JSON.stringify(result)).timestamp).to.equal(timestamp.toISOString());
    }
    expect((await knexClient('messages').where({ id: saved.id }).first()).timestamp).to.equal(raw.timestamp);
  });

  it('maps SQLite UTC text timestamps and preserves nullable timestamps', async () => {
    const id = '00000000-0000-0000-0000-000000000031';
    await knexClient('messages').insert({
      id, role: 'user', conversationId: 'conversation-1',
      content: JSON.stringify([{ type: 'text', text: 'Legacy timestamp' }]), timestamp: '2026-09-08 00:16:18',
    });
    expect((await dao.getMessage(id))?.timestamp?.toISOString()).to.equal('2026-09-08T00:16:18.000Z');
    await knexClient('messages').where({ id }).update({ timestamp: null });
    expect((await dao.getMessage(id))?.timestamp).to.be.null;
    expect(await dao.getMessage('absent')).to.be.null;
  });

  it('inserts a late realtime user transcript before the assistant for the same interaction', async () => {
    await dao.save({
      id: '00000000-0000-0000-0000-000000000001',
      conversationId: 'conversation-1',
      role: 'user',
      content: [{ type: 'text', text: 'Hello' }],
    });

    await dao.save({
      id: '00000000-0000-0000-0000-000000000002',
      conversationId: 'conversation-1',
      role: 'assistant',
      realtime: {
        source: {
          sessionId: 'rt-session-1',
          timelineItemId: 'item-assistant-1',
          contentItemId: 'content-assistant-1',
          turnId: 'rt:turn:8dff3c0bf0970f0a6ad8377c247f6b0c',
        },
      },
      content: [{ type: 'text', contentItemId: 'content-assistant-1', text: 'Nice! What are we getting up to today?' }],
    });

    await dao.save({
      id: '00000000-0000-0000-0000-000000000003',
      conversationId: 'conversation-1',
      role: 'user',
      realtime: {
        source: {
          sessionId: 'rt-session-1',
          timelineItemId: 'item-user-2',
          contentItemId: 'content-user-2',
          turnId: 'rt:turn:8dff3c0bf0970f0a6ad8377c247f6b0c',
        },
      },
      content: [{ type: 'text', contentItemId: 'content-user-2', text: "I'm doing pretty good." }],
    });

    const messages = await dao.getMessages('conversation-1');

    expect(messages.map(message => [message.sequence, message.role, 'text' in message.content[0] ? message.content[0].text : ''])).to.deep.equal([
      [1, 'user', 'Hello'],
      [2, 'user', "I'm doing pretty good."],
      [3, 'assistant', 'Nice! What are we getting up to today?'],
    ]);
  });

  it('updates message content without changing sequence ownership', async () => {
    await dao.save({
      id: '00000000-0000-0000-0000-000000000010',
      conversationId: 'conversation-1',
      role: 'assistant',
      content: [{ type: 'tool_invocation', toolInvocationId: 'tool-1', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'requires_approval' }],
    });

    const updatedMessage = await dao.updateContent('00000000-0000-0000-0000-000000000010', [
      { type: 'tool_invocation', toolInvocationId: 'tool-1', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'completed' },
      { type: 'text', text: 'Approved.' },
    ]);

    expect(updatedMessage?.sequence).to.equal(1);
    expect(updatedMessage?.content).to.deep.equal([
      { type: 'tool_invocation', toolInvocationId: 'tool-1', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'completed' },
      { type: 'text', text: 'Approved.' },
    ]);
  });

  it('returns the existing realtime message for duplicate source metadata', async () => {
    const realtime = {
      source: {
        sessionId: 'rt-session-1',
        timelineItemId: 'item-user-duplicate',
        contentItemId: 'content-user-duplicate',
        turnId: 'rt:turn:user-duplicate',
        entryId: 'rt:entry:user-duplicate',
      },
    };

    const firstSavedMessage = await dao.save({
      id: '00000000-0000-0000-0000-000000000020',
      conversationId: 'conversation-1',
      role: 'user',
      realtime,
      content: [{ type: 'text', contentItemId: 'content-user-duplicate', text: 'Thank you so much.' }],
    });

    const duplicateSavedMessage = await dao.save({
      id: '00000000-0000-0000-0000-000000000021',
      conversationId: 'conversation-1',
      role: 'user',
      realtime,
      content: [{ type: 'text', contentItemId: 'content-user-duplicate', text: 'Thank you so much.' }],
    });

    const messages = await dao.getMessages('conversation-1');

    expect(duplicateSavedMessage.id).to.equal(firstSavedMessage.id);
    expect(messages).to.have.length(1);
    expect(messages[0].sequence).to.equal(1);
  });
});

const createLoggerStub = (): LoggerService => ({
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}) as unknown as LoggerService;

const createRecallRecorderStub = (): ConversationRecallMutationRecorder => ({
  markDirty: async () => undefined,
});

const createMediaReferenceRecorderStub = (): MediaReferenceRecorder => ({
  addReferences: async () => undefined,
  replaceReferences: async () => undefined,
  deleteReferences: async () => undefined,
  deleteReferencesForOwners: async () => undefined,
});
