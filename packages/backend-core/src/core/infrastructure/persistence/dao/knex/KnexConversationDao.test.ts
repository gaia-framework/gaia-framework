import assert from 'node:assert/strict';
import { BOT_EXTERNAL_IDENTITY_PROVIDERS } from '../../../../../shared/types/BotServiceAuthority.js';
import { expect } from 'chai';
import knex, { type Knex } from 'knex';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { up, down } from '../../db/knex/migrations/conversations/20250623005427_create_conversations_table.js';
import { decodeConversationSettings, KnexConversationDao } from './KnexConversationDao.js';
import type { MediaReferenceOwnerType } from '../../repositories/media/KnexMediaReferenceRecorder.js';

describe('KnexConversationDao', () => {
  let knexClient: Knex;
  let dao: KnexConversationDao;
  let dirtyConversationIds: string[];
  let deletedMediaReferenceOwners: Array<{ ownerType: MediaReferenceOwnerType; ownerIds: string[] }>;

  it('persists delegation-only updates, preserves omission and honors owner isolation', async () => {
    expect((await dao.updateConversation('conversation-1', undefined, undefined, undefined, 'user-1', { enabled: true })).delegation)
      .to.deep.equal({ enabled: true });
    expect((await dao.updateConversation('conversation-1', 'Renamed', undefined, undefined, 'user-1')).delegation)
      .to.deep.equal({ enabled: true });
    expect((await dao.updateConversation('conversation-1', undefined, undefined, undefined, 'user-1', { enabled: false })).delegation)
      .to.deep.equal({ enabled: false });
    let rejected = false;

    try { await dao.updateConversation('conversation-1', undefined, undefined, undefined, 'other-owner', { enabled: true }); }
    catch { rejected = true; }

    expect(rejected).to.equal(true);
    expect((await dao.getConversationById('conversation-1')).delegation).to.deep.equal({ enabled: false });
  });

  it('clears delegation to SQL null, normalizes readback and preserves ownership', async () => {
    await dao.updateConversation('conversation-1', undefined, undefined, undefined, 'user-1', { enabled: true });

    try {
      await dao.updateConversation('conversation-1', undefined, undefined, undefined, 'other-owner', null);
      expect.fail('Another owner must not clear the override');
    } catch {
      expect((await dao.getConversationById('conversation-1')).delegation).to.deep.equal({ enabled: true });
    }

    const cleared = await dao.updateConversation('conversation-1', undefined, undefined, undefined, 'user-1', null);

    expect(cleared.delegation).to.be.undefined;
    expect((await knexClient('conversations').where({ id: 'conversation-1' }).first()).delegation).to.be.null;
    expect((await dao.getConversationById('conversation-1')).delegation).to.be.undefined;
    expect((await dao.updateConversation('conversation-1', 'Renamed', undefined, undefined, 'user-1')).delegation)
      .to.be.undefined;
    expect((await dao.updateConversation('conversation-1', undefined, undefined, undefined, 'user-1', { enabled: false })).delegation)
      .to.deep.equal({ enabled: false });
  });

  it('omits child Conversations from the chat list and leaves their main-list activity untouched', async () => {
    await knexClient('conversations').where({ id: 'conversation-1' }).update({ purpose: 'subagent', lastActivityAt: 100 });
    await knexClient('conversation_participants').insert({ conversationId: 'conversation-1', userId: 'user-1', participantType: 'user', role: 'owner', joinedAt: new Date() });

    expect(await dao.getConversationsByUserId('user-1')).to.deep.equal([]);
    await dao.updateConversationActivity('conversation-1', new Date(1000), 'assistant_message');

    expect((await knexClient('conversations').where({ id: 'conversation-1' }).first()).lastActivityAt).to.equal(100);
    expect((await dao.getConversationById('conversation-1')).purpose).to.equal('subagent');
  });

  for (const source of BOT_EXTERNAL_IDENTITY_PROVIDERS) {
    it(`rejects new ${source} chats assigned to a private project`, async () => {
      await knexClient.schema.createTable('projects', table => {
        table.string('id').primary();
        table.string('userId');
      });
      await knexClient('projects').insert({ id: 'project', userId: 'user-1' });

      await assert.rejects(dao.saveConversation({
        id: 'bot-chat', userId: 'user-1', title: 'Bot', model: 'fixture',
        source, projectId: 'project',
      }), /private conversations only/);

      expect(await knexClient('conversations').where({ id: 'bot-chat' })).to.have.length(0);
    });
  }

  beforeEach(async () => {
    knexClient = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await knexClient.schema.createTable('memory_chat_defaults', t => { t.string('userId').primary(); t.boolean('fresh'); });
    await up(knexClient);
    await knexClient.schema.alterTable('conversations', table => {
      table.boolean('fresh').notNullable().defaultTo(false);
      table.string('purpose').notNullable().defaultTo('chat');
      table.json('delegation').nullable();
      table.string('sourceServiceUserId').nullable();
      table.timestamp('sourceServiceBoundAt').nullable();
    });
    await knexClient.schema.createTable('instructions', (table) => {
      table.uuid('id').primary();
      table.string('userId').notNullable();
      table.text('content').notNullable();
      table.timestamp('createdAt').notNullable();
      table.timestamp('updatedAt').notNullable();
    });
    await knexClient.schema.createTable('conversation_participants', (table) => {
      table.string('conversationId').notNullable();
      table.string('userId').notNullable();
      table.string('participantType').notNullable();
      table.string('role').notNullable();
      table.timestamp('joinedAt').notNullable();
      table.primary(['conversationId', 'userId']);
    });
    await knexClient.schema.createTable('conversation_participant_state', (table) => {
      table.string('conversationId').notNullable();
      table.string('userId').notNullable();
      table.integer('lastReadMessageSequence').nullable();
      table.timestamp('lastReadAt').nullable();
      table.primary(['conversationId', 'userId']);
    });
    await knexClient.schema.createTable('messages', table => {
      table.string('id').primary();
      table.string('conversationId').notNullable();
    });
    await knexClient.schema.createTable('runs', table => {
      table.string('id').primary();
      table.string('conversationId').notNullable();
    });

    for (const tableName of ['run_events', 'run_approval_requests', 'run_approval_checkpoints', 'tool_invocations']) {
      await knexClient.schema.createTable(tableName, table => {
        table.string('id').primary();
        table.string('runId').notNullable();
      });
    }

    await knexClient('conversations').insert({
      id: 'conversation-1',
      title: 'Original title',
      userId: 'user-1',
      model: 'openai/gpt-5.6-terra',
    });
    dirtyConversationIds = [];
    deletedMediaReferenceOwners = [];
    dao = new KnexConversationDao(
      createLoggerStub(),
      knexClient,
      {
        markDirty: async (_transaction, input) => {
          dirtyConversationIds.push(input.conversationId);
        },
      },
      {
        addReferences: async () => undefined,
        replaceReferences: async () => undefined,
        deleteReferences: async () => undefined,
        deleteReferencesForOwners: async (_transaction, ownerType, ownerIds) => {
          deletedMediaReferenceOwners.push({ ownerType, ownerIds });
        },
      },
    );
  });

  afterEach(async () => {
    for (const tableName of ['tool_invocations', 'run_approval_checkpoints', 'run_approval_requests', 'run_events', 'runs', 'messages']) {
      await knexClient.schema.dropTableIfExists(tableName);
    }

    await knexClient.schema.dropTableIfExists('conversation_participant_state');
    await knexClient.schema.dropTableIfExists('conversation_participants');
    await down(knexClient);
    await knexClient.schema.dropTableIfExists('instructions');
    await knexClient.destroy();
  });

  it('preserves the scoped tool list and a subsequently restricted selection on SQLite', async () => {
    const saved = await dao.saveConversation({
      title: "Scoped conversation", userId: "user-1", model: "fixture", tools: [{ name: "get_inventory_level" }],
    });
    expect((await dao.getConversationById(saved.id!)).tools).to.deep.equal([{ name: "get_inventory_level" }]);

    await knexClient("conversations").where({ id: saved.id }).update({ tools: JSON.stringify([]) });
    expect((await dao.getConversationById(saved.id!)).tools).to.deep.equal([]);
  });

  it('maps SQLite epoch dates on save, list, lookup, and update without changing persisted values', async () => {
    const createdAt = new Date('2026-09-07T23:00:00.000Z');
    const lastActivityAt = new Date('2026-09-08T00:16:18.953Z');
    const saved = await dao.saveConversation({
      id: 'conversation-dates', title: 'Dates', userId: 'user-1', model: 'test-model',
      createdAt, lastActivityAt,
    });
    const raw = await knexClient('conversations').where({ id: saved.id }).first();

    expect(raw.createdAt).to.equal(createdAt.getTime());
    expect(raw.lastActivityAt).to.equal(lastActivityAt.getTime());

    const results = [
      saved,
      await dao.getConversationById(saved.id!),
      await dao.getConversation({ id: saved.id!, userId: 'user-1' }),
      ...(await dao.getConversationsByUserId('user-1')),
      await dao.updateConversation(saved.id!, 'Updated dates'),
    ];

    for (const result of results) {
      expect(result?.createdAt).to.be.instanceOf(Date);
      expect(result?.lastActivityAt).to.be.instanceOf(Date);

      const wire = JSON.parse(JSON.stringify(result));

      expect(wire.createdAt).to.equal(createdAt.toISOString());
      expect(wire.lastActivityAt).to.equal(lastActivityAt.toISOString());
    }

    expect(await knexClient('conversations').where({ id: saved.id }).first('createdAt', 'lastActivityAt'))
      .to.deep.equal({ createdAt: raw.createdAt, lastActivityAt: raw.lastActivityAt });
  });

  it('maps SQLite UTC text dates and preserves nullable timestamps', async () => {
    await knexClient('conversations').where({ id: 'conversation-1' }).update({
      createdAt: '2026-09-08 00:16:18', lastActivityAt: null,
    });

    const conversation = await dao.getConversationById('conversation-1');

    expect(conversation.createdAt?.toISOString()).to.equal('2026-09-08T00:16:18.000Z');
    expect(conversation.lastActivityAt).to.be.null;
    expect(await dao.getConversation({ id: 'absent', userId: 'user-1' })).to.be.null;
  });

  it('hydrates SQLite JSON settings through save, lookup, list and update without rewriting storage', async () => {
    const settings = { maxTokens: 1024, temperature: 0, reasoningEffort: 'none' as const };
    const saved = await dao.saveConversation({
      id: 'conversation-settings', title: 'Settings', userId: 'user-1', model: 'test-model', settings,
    });
    const stored = await knexClient('conversations').where({ id: saved.id }).first('settings');

    expect(stored.settings).to.equal(JSON.stringify(settings));

    const results = [
      saved,
      await dao.getConversationById(saved.id!),
      await dao.getConversation({ id: saved.id!, userId: 'user-1' }),
      ...(await dao.getConversationsByUserId('user-1')).filter(conversation => conversation.id === saved.id),
      await dao.updateConversation(saved.id!, 'Updated settings'),
    ];

    for (const result of results) {
      expect(result?.settings).to.deep.equal(settings);
      expect(JSON.parse(JSON.stringify(result)).settings).to.deep.equal(settings);
    }

    expect(await knexClient('conversations').where({ id: saved.id }).first('settings')).to.deep.equal(stored);
  });

  it('preserves legacy null settings rather than inventing generation defaults', async () => {
    expect((await dao.getConversationById('conversation-1')).settings).to.be.null;
    await knexClient('conversations').where({ id: 'conversation-1' }).update({ settings: 'null' });

    expect((await dao.getConversationById('conversation-1')).settings).to.be.null;
  });

  it('preserves PostgreSQL settings objects and omitted or empty legacy settings', () => {
    const settings = { maxTokens: 1024, temperature: 0, reasoningEffort: 'none' as const };

    expect(decodeConversationSettings(settings)).to.equal(settings);
    expect(decodeConversationSettings(undefined)).to.be.undefined;
    expect(decodeConversationSettings(null)).to.be.null;
    expect(decodeConversationSettings({})).to.deep.equal({});
    expect(decodeConversationSettings('{}')).to.deep.equal({});
  });

  it('rejects stored arrays and scalar settings instead of returning spreadable JSON text', () => {
    for (const value of ['[]', 'true', '1024', '"invalid"', [], 1024, true]) {
      expect(() => decodeConversationSettings(value)).to.throw('Invalid stored conversation settings');
    }

    expect(() => decodeConversationSettings('{invalid')).to.throw(SyntaxError);
  });

  it('distinguishes omitted fields from explicit empty-string updates', async () => {
    const titleUpdated = await dao.updateConversation('conversation-1', '');

    expect(titleUpdated.title).to.equal('');
    expect(dirtyConversationIds).to.deep.equal(['conversation-1']);

    const modelUpdated = await dao.updateConversation('conversation-1', undefined, '');

    expect(modelUpdated.model).to.equal('');
    expect(dirtyConversationIds).to.deep.equal(['conversation-1']);

    let error: unknown;

    try {
      await dao.updateConversation('conversation-1');
    } catch (caught) {
      error = caught;
    }

    expect(error).to.be.instanceOf(Error);
    expect((error as Error).message).to.equal('No fields provided for update');
  });

  it('stores only conversation personalization for an Assistant-bound conversation', async () => {
    const saved = await dao.saveConversation(
      {
        id: 'conversation-snapshot',
        title: 'Snapshot',
        userId: 'user-1',
        model: 'openai/gpt-5.6-terra',
        assistantId: 'assistant-1',
      },
      'Conversation personalization',
    );

    expect(saved.instructions).to.equal('Conversation personalization');
    expect(saved.instructionsId).to.be.a('string');
    expect(await knexClient('instructions').where({ userId: 'user-1' })).to.have.length(1);
  });

  it('clears and deletes conversation personalization without affecting the Assistant binding', async () => {
    await dao.saveConversation(
      {
        id: 'conversation-clear',
        title: 'Snapshot',
        userId: 'user-1',
        model: 'openai/gpt-5.6-terra',
        assistantId: 'assistant-1',
      },
      'Conversation personalization',
    );

    const updated = await dao.updateConversation(
      'conversation-clear',
      undefined,
      undefined,
      null,
      'user-1',
    );

    expect(updated.instructions).to.be.null;
    expect(updated.instructionsId).to.be.null;
    expect(updated.assistantId).to.equal('assistant-1');

    await dao.deleteConversation('conversation-clear');

    expect(await knexClient('instructions').where({ userId: 'user-1' })).to.be.empty;
  });

  it('removes media references for every record cascaded with a conversation', async () => {
    await knexClient('messages').insert({ id: 'message-1', conversationId: 'conversation-1' });
    await knexClient('runs').insert({ id: 'run-1', conversationId: 'conversation-1' });
    await knexClient('runs').insert({ id: 'unrelated-run', conversationId: 'another-conversation' });
    await knexClient('run_events').insert({ id: 'event-1', runId: 'run-1' });
    await knexClient('run_approval_requests').insert({ id: 'request-1', runId: 'run-1' });
    await knexClient('run_approval_checkpoints').insert({ id: 'checkpoint-1', runId: 'run-1' });
    await knexClient('tool_invocations').insert({ id: 'tool-1', runId: 'run-1' });

    await dao.deleteConversation('conversation-1');

    expect((await knexClient('runs')).map(run => run.id)).to.deep.equal(['unrelated-run']);
    expect(deletedMediaReferenceOwners).to.deep.equal([
      { ownerType: 'message', ownerIds: ['message-1'] },
      { ownerType: 'run_snapshot', ownerIds: ['run-1'] },
      { ownerType: 'run_continuation', ownerIds: ['run-1'] },
      { ownerType: 'run_event', ownerIds: ['event-1'] },
      { ownerType: 'run_approval', ownerIds: ['request-1', 'checkpoint-1'] },
      { ownerType: 'tool_invocation', ownerIds: ['tool-1'] },
    ]);
  });
});

const createLoggerStub = (): LoggerService => ({
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}) as unknown as LoggerService;
