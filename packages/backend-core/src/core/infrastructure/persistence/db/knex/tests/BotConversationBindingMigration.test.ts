import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { up as createUsers, down as dropUsers } from '../../../../../../modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as createApiKeys, down as dropApiKeys } from '../../../../../../modules/auth/infrastructure/persistence/db/knex/migrations/api_keys/20250623004803_create_api_keys_table.js';
import { up as createInstructions, down as dropInstructions } from '../migrations/instructions/20250623005200_create_instructions_table.js';
import { up as createAssistants, down as dropAssistants } from '../migrations/assistants/20250623005307_create_assistants_table.js';
import { up as createConversations, down as dropConversations } from '../migrations/conversations/20250623005427_create_conversations_table.js';
import {
  up as addBotServiceBinding,
  down as dropBotServiceBinding,
} from '../migrations/conversations/20260815001000_add_conversation_bot_service_binding.js';

describe('bot Conversation service binding migration', () => {
  let database: Knex;

  beforeEach(async () => {
    database = createKnex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await database.raw('PRAGMA foreign_keys = ON');
    await createUsers(database);
    await createApiKeys(database);
    await createInstructions(database);
    await createAssistants(database);
    await createConversations(database);
  });

  afterEach(async () => database.destroy());

  it('backfills legacy bot Conversations only for one unambiguous active service', async () => {
    await database('users').insert([
      { id: 'user-1', type: 'user', status: 'active' },
      { id: 'bot-1', type: 'service', servicePurpose: 'bot', status: 'active' },
      { id: 'bot-without-key', type: 'service', servicePurpose: 'bot', status: 'active' },
    ]);
    await seedBotKey('bot-1');
    await seedConversation('conversation-1', 'discord', 'channel-1');
    await seedConversation('conversation-2', 'web', null);

    await addBotServiceBinding(database);

    const botConversation = await database('conversations').where({ id: 'conversation-1' }).first();
    expect(botConversation.sourceServiceUserId).to.equal('bot-1');
    expect(botConversation.sourceServiceBoundAt).not.to.be.null;
    const webConversation = await database('conversations').where({ id: 'conversation-2' }).first();
    expect(webConversation.sourceServiceUserId).to.be.null;
    expect(webConversation.sourceServiceBoundAt).to.be.null;
  });

  it('leaves ambiguous legacy Conversations eligible for a one-time runtime claim', async () => {
    await database('users').insert([
      { id: 'user-1', type: 'user', status: 'active' },
      { id: 'bot-1', type: 'service', servicePurpose: 'bot', status: 'active' },
      { id: 'bot-2', type: 'service', servicePurpose: 'bot', status: 'active' },
    ]);
    await seedBotKey('bot-1');
    await seedBotKey('bot-2');
    await seedConversation('conversation-1', 'slack', 'channel-1');

    await addBotServiceBinding(database);

    expect(await database('conversations').where({ id: 'conversation-1' }).first())
      .to.include({ sourceServiceUserId: null, sourceServiceBoundAt: null });
  });

  it('retains proof of a prior binding when its Bot Service is deleted', async () => {
    await database('users').insert([
      { id: 'user-1', type: 'user', status: 'active' },
      { id: 'bot-1', type: 'service', servicePurpose: 'bot', status: 'active' },
    ]);
    await seedBotKey('bot-1');
    await seedConversation('conversation-1', 'telegram', '1234');
    await addBotServiceBinding(database);

    await database('users').where({ id: 'bot-1' }).del();

    const conversation = await database('conversations').where({ id: 'conversation-1' }).first();
    expect(conversation.sourceServiceUserId).to.be.null;
    expect(conversation.sourceServiceBoundAt).not.to.be.null;
  });

  it('rolls the additive binding columns and index back', async () => {
    await addBotServiceBinding(database);
    expect(await database.schema.hasColumn('conversations', 'sourceServiceUserId')).to.equal(true);
    expect(await database.schema.hasColumn('conversations', 'sourceServiceBoundAt')).to.equal(true);

    await dropBotServiceBinding(database);

    expect(await database.schema.hasColumn('conversations', 'sourceServiceUserId')).to.equal(false);
    expect(await database.schema.hasColumn('conversations', 'sourceServiceBoundAt')).to.equal(false);
    await dropConversations(database);
    await dropAssistants(database);
    await dropInstructions(database);
    await dropApiKeys(database);
    await dropUsers(database);
  });

  async function seedConversation(
    id: string,
    source: string,
    sourceConversationId: string | null,
  ): Promise<void> {
    await database('conversations').insert({
      id,
      title: id,
      userId: 'user-1',
      model: 'test/model',
      source,
      sourceConversationId,
    });
  }

  async function seedBotKey(userId: string): Promise<void> {
    const now = new Date();
    await database('api_keys').insert({
      id: `${userId}-key`,
      userId,
      name: `${userId} key`,
      hashedSecret: 'hash',
      createdBy: 'user-1',
      authorizationMode: 'scoped',
      capabilities: JSON.stringify([
        'bot:exchange-external-user',
        'bot:create-link-token',
        'bot:create-unlink-token',
        'bot:receive-deliveries',
      ]),
      createdAt: now,
      updatedAt: now,
    });
  }
});
