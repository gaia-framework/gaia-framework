import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { up as createUsers, down as dropUsers } from '../../../../../../modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as createInstructions, down as dropInstructions } from '../migrations/instructions/20250623005200_create_instructions_table.js';
import { up as createAssistants, down as dropAssistants } from '../migrations/assistants/20250623005307_create_assistants_table.js';
import { up as createConversations, down as dropConversations } from '../migrations/conversations/20250623005427_create_conversations_table.js';
import { up as createPreferences, down as dropPreferences } from '../../../../../../modules/user/infrastructure/persistence/db/knex/migrations/users/20260417050000_create_user_preferences_table.js';

describe('instruction ownership schema migrations', () => {
  let database: Knex;

  beforeEach(async () => {
    database = createKnex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await database.raw('PRAGMA foreign_keys = ON');
    await migrateUp(database);
  });

  afterEach(async () => database.destroy());

  it('creates normalized records and owner references', async () => {
    expect(Object.keys(await database('instructions').columnInfo())).to.have.members([
      'id',
      'userId',
      'content',
      'createdAt',
      'updatedAt',
    ]);
    expect(await database.schema.hasColumn('assistants', 'instructionsId')).to.equal(true);
    expect(await database.schema.hasColumn('conversations', 'instructionsId')).to.equal(true);
    expect(await database.schema.hasColumn('conversations', 'assistantInstructionsId')).to.equal(false);
    expect(await database.schema.hasColumn('user_preferences', 'customInstructionsId')).to.equal(true);

    const indexes = await database.raw("PRAGMA index_list('instructions')");
    expect(indexes.some((index: { name: string }) => index.name === 'instructions_user_updated_idx')).to.equal(true);
  });

  it('cascades user-owned instructions and clears parent references', async () => {
    await seedOwners(database);

    await database('instructions').where({ id: ASSISTANT_INSTRUCTION_ID }).del();
    expect((await database('assistants').where({ id: 'assistant-1' }).first()).instructionsId).to.be.null;

    await database('users').where({ id: 'user-1' }).del();
    expect(await database('instructions').where({ userId: 'user-1' })).to.be.empty;
    expect((await database('conversations').where({ id: 'conversation-1' }).first()).instructionsId).to.be.null;
    expect(await database('user_preferences').where({ userId: 'user-1' }).first()).to.be.undefined;
  });

  it('rolls the fresh ownership schema back in dependency order', async () => {
    await migrateDown(database);

    for (const table of ['user_preferences', 'conversations', 'assistants', 'instructions', 'users']) {
      expect(await database.schema.hasTable(table)).to.equal(false);
    }
  });

});

const ASSISTANT_INSTRUCTION_ID = '11111111-1111-4111-8111-111111111111';
const CONVERSATION_INSTRUCTION_ID = '22222222-2222-4222-8222-222222222222';
const USER_INSTRUCTION_ID = '33333333-3333-4333-8333-333333333333';

async function migrateUp(database: Knex): Promise<void> {
  await createUsers(database);
  await createInstructions(database);
  await createAssistants(database);
  await createConversations(database);
  await createPreferences(database);
}

async function migrateDown(database: Knex): Promise<void> {
  await dropPreferences(database);
  await dropConversations(database);
  await dropAssistants(database);
  await dropInstructions(database);
  await dropUsers(database);
}

async function seedOwners(database: Knex): Promise<void> {
  await database('users').insert({ id: 'user-1' });
  await database('instructions').insert([
    { id: ASSISTANT_INSTRUCTION_ID, userId: 'user-1', content: 'Assistant identity' },
    { id: CONVERSATION_INSTRUCTION_ID, userId: 'user-1', content: 'Conversation snapshot' },
    { id: USER_INSTRUCTION_ID, userId: 'user-1', content: 'User preference' },
  ]);
  await database('assistants').insert({
    id: 'assistant-1',
    name: 'Assistant',
    model: 'model',
    createdBy: 'user-1',
    instructionsId: ASSISTANT_INSTRUCTION_ID,
  });
  await database('conversations').insert({
    id: 'conversation-1',
    title: 'Conversation',
    userId: 'user-1',
    model: 'model',
    assistantId: 'assistant-1',
    instructionsId: CONVERSATION_INSTRUCTION_ID,
  });
  await database('user_preferences').insert({
    userId: 'user-1',
    customInstructionsId: USER_INSTRUCTION_ID,
  });
}
