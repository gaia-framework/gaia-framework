import { randomUUID } from 'node:crypto';
import * as chai from 'chai';
import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import createKnex, { type Knex } from 'knex';
import {
  up as addConversationBinding,
  down as removeConversationBinding,
} from '../../../src/core/infrastructure/persistence/db/knex/migrations/conversations/20260815001000_add_conversation_bot_service_binding.js';
import {
  up as createRoutedInvocations,
  down as removeRoutedInvocations,
} from '../../../src/core/infrastructure/persistence/db/knex/migrations/scheduled_tasks/20260815001200_create_bot_delivery_routed_invocations.js';
import { up as createApiKeys } from '../../../src/modules/auth/infrastructure/persistence/db/knex/migrations/api_keys/20250623004803_create_api_keys_table.js';
import { up as createUsers } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as addUserVersion } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20260801000200_add_user_state_version.js';

chai.use(chaiAsPromised);

const describePostgres = process.env.GAIA_RUN_POSTGRES_BOT_DELIVERY_TESTS === 'true'
  ? describe
  : describe.skip;
const BOT_KEY_ID = '11111111-1111-4111-8111-111111111111';

describePostgres('scheduled Bot Service PostgreSQL persistence', function () {
  this.timeout(30_000);
  let admin: Knex;
  let database: Knex;
  let schemaName: string;

  beforeEach(async () => {
    schemaName = `bot_delivery_${randomUUID().replaceAll('-', '')}`;
    admin = createPostgresClient();
    await admin.raw('CREATE SCHEMA ??', [schemaName]);
    database = createPostgresClient(schemaName);
    await createUsers(database);
    await addUserVersion(database);
    await createApiKeys(database);
    await createConversationFixture(database);
  });

  afterEach(async () => {
    await database?.destroy();
    if (admin && schemaName) await admin.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schemaName]);
    await admin?.destroy();
  });

  it('binds current Bot Service authority, creates routed metadata, and rolls back', async () => {
    await seedCurrentAuthority(database);
    await addConversationBinding(database);
    await createRoutedInvocations(database);

    const key = await database('api_keys').where({ id: BOT_KEY_ID }).first('capabilities');
    const capabilities = Array.isArray(key.capabilities)
      ? key.capabilities
      : JSON.parse(key.capabilities);
    expect(capabilities).to.have.members([
      'bot:exchange-external-user',
      'bot:create-link-token',
      'bot:create-unlink-token',
      'bot:receive-deliveries',
    ]);

    const conversation = await database('conversations').where({ id: 'conversation-1' }).first();
    expect(conversation.sourceServiceUserId).to.equal('bot-service-1');
    expect(conversation.sourceServiceBoundAt).not.to.be.null;

    await database('bot_delivery_routed_invocations').insert({
      invocationId: 'invocation-1',
      targetId: 'bot-service-1:discord_bot',
      action: 'scheduled_delivery.deliver',
      idempotencyKey: 'delivery-attempt-1',
      requestHash: 'a'.repeat(64),
      ownerGeneration: 1,
      status: 'pending',
      deadlineAt: new Date(Date.now() + 60_000),
    });
    await expect(database('bot_delivery_routed_invocations').insert({
      invocationId: 'invocation-2',
      targetId: 'bot-service-1:discord_bot',
      action: 'scheduled_delivery.deliver',
      idempotencyKey: 'delivery-attempt-1',
      requestHash: 'b'.repeat(64),
      ownerGeneration: 1,
      status: 'pending',
      deadlineAt: new Date(Date.now() + 60_000),
    })).to.be.rejected;

    await removeRoutedInvocations(database);
    await removeConversationBinding(database);

    expect(await database.schema.hasTable('bot_delivery_routed_invocations')).to.equal(false);
    expect(await database.schema.hasColumn('conversations', 'sourceServiceUserId')).to.equal(false);
  });
});

async function createConversationFixture(database: Knex): Promise<void> {
  await database.schema.createTable('conversations', table => {
    table.string('id').primary();
    table.string('userId').notNullable();
    table.string('source').nullable();
    table.string('sourceConversationId').nullable();
  });
}

async function seedCurrentAuthority(database: Knex): Promise<void> {
  const now = new Date();
  await database('users').insert([
    {
      id: 'bot-service-1',
      name: 'Bot service',
      type: 'service',
      servicePurpose: 'bot',
      role: 'user',
      status: 'active',
      stateVersion: 0,
      authSessionVersion: 0,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'user-1',
      name: 'User',
      type: 'user',
      servicePurpose: 'general',
      role: 'user',
      status: 'active',
      stateVersion: 0,
      authSessionVersion: 0,
      createdAt: now,
      updatedAt: now,
    },
  ]);
  await database('api_keys').insert({
    id: BOT_KEY_ID,
    userId: 'bot-service-1',
    name: 'Bot Service key',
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
  await database('conversations').insert({
    id: 'conversation-1',
    userId: 'user-1',
    source: 'discord',
    sourceConversationId: 'discord-target-1',
  });
}

function createPostgresClient(searchPath?: string): Knex {
  const connectionString = process.env.POSTGRES_INTEGRATION_DATABASE_URL;
  return createKnex({
    client: 'pg',
    connection: connectionString
      ? { connectionString }
      : {
          host: process.env.POSTGRES_DATABASE_HOST ?? 'localhost',
          port: Number(process.env.POSTGRES_PORT ?? 5432),
          database: process.env.POSTGRES_DATABASE_NAME ?? 'gaia',
          user: process.env.POSTGRES_USER,
          password: process.env.POSTGRES_PASSWORD,
        },
    ...(searchPath ? { searchPath: [searchPath] } : {}),
    pool: { min: 0, max: 2 },
  });
}
