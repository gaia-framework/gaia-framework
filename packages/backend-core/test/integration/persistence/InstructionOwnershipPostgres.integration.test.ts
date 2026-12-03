import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { up as createUsers, down as dropUsers } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as createInstructions, down as dropInstructions } from '../../../src/core/infrastructure/persistence/db/knex/migrations/instructions/20250623005200_create_instructions_table.js';
import { up as createAssistants, down as dropAssistants } from '../../../src/core/infrastructure/persistence/db/knex/migrations/assistants/20250623005307_create_assistants_table.js';
import { up as createConversations, down as dropConversations } from '../../../src/core/infrastructure/persistence/db/knex/migrations/conversations/20250623005427_create_conversations_table.js';
import { up as createPreferences, down as dropPreferences } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20260417050000_create_user_preferences_table.js';

const describePostgres = process.env.GAIA_RUN_POSTGRES_INSTRUCTION_TESTS === 'true'
  ? describe
  : describe.skip;

describePostgres('instruction ownership PostgreSQL schema', function () {
  this.timeout(30_000);
  let admin: Knex;
  let database: Knex;
  let schemaName: string;

  beforeEach(async () => {
    schemaName = `instruction_test_${randomUUID().replaceAll('-', '')}`;
    admin = createPostgresClient();
    await admin.raw('CREATE SCHEMA ??', [schemaName]);
    database = createPostgresClient(schemaName);
    await migrateUp(database);
  });

  afterEach(async () => {
    await database?.destroy();
    if (admin && schemaName) await admin.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schemaName]);
    await admin?.destroy();
  });

  it('enforces ownership, parent cleanup, and rollback', async () => {
    await database('users').insert({ id: 'user-1' });
    await database('instructions').insert({
      id: '11111111-1111-4111-8111-111111111111',
      userId: 'user-1',
      content: 'Conversation personalization',
    });
    await database('conversations').insert({
      id: 'conversation-1',
      title: 'Conversation',
      userId: 'user-1',
      model: 'model',
      instructionsId: '11111111-1111-4111-8111-111111111111',
    });

    await database('users').where({ id: 'user-1' }).del();
    expect(await database('instructions')).to.be.empty;
    const conversation = await database('conversations').where({ id: 'conversation-1' }).first();
    expect(conversation.instructionsId).to.be.null;
    expect(await database.schema.hasColumn('conversations', 'assistantInstructionsId')).to.equal(false);

    const indexes = await database.raw(`
      select indexname from pg_indexes
      where schemaname = current_schema() and indexname = 'instructions_user_updated_idx'
    `);
    expect(indexes.rows).to.have.length(1);

    await migrateDown(database);
    expect(await database.schema.hasTable('instructions')).to.equal(false);
    expect(await database.schema.hasTable('users')).to.equal(false);
  });
});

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

function createPostgresClient(searchPath?: string): Knex {
  const connectionString = process.env.POSTGRES_INTEGRATION_DATABASE_URL;
  const ssl = process.env.POSTGRES_DATABASE_SSL_ENABLED === 'true'
    ? {
        rejectUnauthorized:
          process.env.POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false',
      }
    : undefined;
  return createKnex({
    client: 'pg',
    connection: connectionString
      ? { connectionString, ssl }
      : {
          host: process.env.POSTGRES_DATABASE_HOST ?? 'localhost',
          port: Number(process.env.POSTGRES_PORT ?? 5432),
          database: process.env.POSTGRES_DATABASE_NAME ?? 'gaia',
          user: process.env.POSTGRES_USER,
          password: process.env.POSTGRES_PASSWORD,
          ssl,
        },
    ...(searchPath ? { searchPath: [searchPath] } : {}),
    pool: { min: 0, max: 2 },
  });
}
