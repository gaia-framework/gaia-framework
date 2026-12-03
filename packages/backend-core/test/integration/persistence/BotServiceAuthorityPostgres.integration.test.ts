import { randomUUID } from 'node:crypto';
import * as chai from 'chai';
import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import createKnex, { type Knex } from 'knex';
import { BotServiceCredentialUnitOfWork } from '../../../src/modules/admin/application/services/BotServiceCredentialUnitOfWork.js';
import { KnexBotServiceApiKeyStore } from '../../../src/modules/auth/infrastructure/persistence/BotServiceApiKeyStore.js';
import type { ApiKey } from '../../../src/modules/auth/domain/models/ApiKey.js';
import { up as createApiKeys, down as dropApiKeys } from '../../../src/modules/auth/infrastructure/persistence/db/knex/migrations/api_keys/20250623004803_create_api_keys_table.js';
import type { User } from '../../../src/modules/user/domain/models/User.js';
import { up as createUsers, down as dropUsers } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as addUserVersion, down as dropUserVersion } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20260801000200_add_user_state_version.js';
import { KnexBotServiceUserStore } from '../../../src/modules/user/infrastructure/persistence/BotServiceUserStore.js';
import { KnexDatabaseUnitOfWork } from '../../../src/shared/persistence/knex/KnexDatabaseUnitOfWork.js';

chai.use(chaiAsPromised);

const describePostgres = process.env.GAIA_RUN_POSTGRES_BOT_AUTH_TESTS === 'true'
  ? describe
  : describe.skip;

describePostgres('bot service authority PostgreSQL persistence', function () {
  this.timeout(30_000);
  let admin: Knex;
  let firstDatabase: Knex;
  let secondDatabase: Knex;
  let schemaName: string;

  beforeEach(async () => {
    schemaName = `bot_authority_${randomUUID().replaceAll('-', '')}`;
    admin = createPostgresClient();
    await admin.raw('CREATE SCHEMA ??', [schemaName]);
    firstDatabase = createPostgresClient(schemaName);
    secondDatabase = createPostgresClient(schemaName);
    await migrateUp(firstDatabase);
  });

  afterEach(async () => {
    await firstDatabase?.destroy();
    await secondDatabase?.destroy();
    if (admin && schemaName) await admin.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schemaName]);
    await admin?.destroy();
  });

  it('allows one concurrent provision and leaves one complete credential pair', async () => {
    const firstStore = createStore(firstDatabase);
    const secondStore = createStore(secondDatabase);
    const records = createRecords();

    const outcomes = await Promise.allSettled([
      firstStore.provision(records.user, records.key),
      secondStore.provision(records.user, records.key),
    ]);

    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).to.have.length(1);
    expect(await firstDatabase('users').where({ id: records.user.id })).to.have.length(1);
    expect(await firstDatabase('api_keys').where({ id: records.key.id })).to.have.length(1);
  });

  it('creates authority columns and index in the initial PostgreSQL schema', async () => {
    const capabilities = await firstDatabase('information_schema.columns')
      .select('data_type')
      .where({ table_schema: schemaName, table_name: 'api_keys', column_name: 'capabilities' })
      .first();
    const index = await firstDatabase('pg_indexes')
      .select('indexname')
      .where({ schemaname: schemaName, tablename: 'api_keys', indexname: 'api_keys_authorizationMode_revokedAt_idx' })
      .first();

    expect(capabilities?.data_type).to.equal('jsonb');
    expect(index?.indexname).to.equal('api_keys_authorizationMode_revokedAt_idx');
  });

  it('allows one concurrent rotation and rolls back the losing replacement', async () => {
    const firstStore = createStore(firstDatabase);
    const secondStore = createStore(secondDatabase);
    const records = createRecords();
    await firstStore.provision(records.user, records.key);

    const outcomes = await Promise.allSettled([
      firstStore.rotate(records.user.id, records.key.id, createRecords(records.user.id, '11111111-1111-4111-8111-111111111112').key),
      secondStore.rotate(records.user.id, records.key.id, createRecords(records.user.id, '11111111-1111-4111-8111-111111111113').key),
    ]);

    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).to.have.length(1);
    const keys = await firstDatabase('api_keys').where({ userId: records.user.id }).orderBy('id');
    expect(keys).to.have.length(2);
    expect(keys.find(key => key.id === records.key.id)?.revokedAt).not.to.be.null;
    expect(keys.filter(key => key.id !== records.key.id && key.revokedAt === null)).to.have.length(1);
  });

  it('deletes the service and credentials atomically and rolls the schema back', async () => {
    const store = createStore(firstDatabase);
    const records = createRecords();
    await store.provision(records.user, records.key);

    expect(await store.deleteService(records.user.id)).to.equal(true);
    expect(await firstDatabase('users').where({ id: records.user.id })).to.be.empty;
    expect(await firstDatabase('api_keys').where({ userId: records.user.id })).to.be.empty;

    await migrateDown(firstDatabase);
    expect(await firstDatabase.schema.hasTable('api_keys')).to.equal(false);
    expect(await firstDatabase.schema.hasTable('users')).to.equal(false);
  });
});

function createStore(database: Knex): BotServiceCredentialUnitOfWork {
  return new BotServiceCredentialUnitOfWork(
    new KnexDatabaseUnitOfWork(database),
    new KnexBotServiceUserStore(),
    new KnexBotServiceApiKeyStore(),
  );
}

function createRecords(
  userId = 'bot-service-1',
  keyId = '11111111-1111-4111-8111-111111111111',
): { user: User; key: ApiKey } {
  const now = new Date();
  return {
    user: {
      id: userId,
      name: 'Bot service',
      type: 'service',
      servicePurpose: 'bot',
      status: 'active',
      role: 'user',
      createdBy: 'admin',
      createdAt: now,
      updatedAt: now,
      stateVersion: 0,
    },
    key: {
      id: keyId,
      userId,
      name: 'Bot service key',
      hashedSecret: 'hash',
      createdBy: 'admin',
      createdAt: now,
      authorizationMode: 'scoped',
      capabilities: [
        'bot:create-link-token',
        'bot:create-unlink-token',
        'bot:exchange-external-user',
        'bot:receive-deliveries',
      ],
    },
  };
}

async function migrateUp(database: Knex): Promise<void> {
  await createUsers(database);
  await addUserVersion(database);
  await createApiKeys(database);
}

async function migrateDown(database: Knex): Promise<void> {
  await dropApiKeys(database);
  await dropUserVersion(database);
  await dropUsers(database);
}

function createPostgresClient(searchPath?: string): Knex {
  const connectionString = process.env.POSTGRES_INTEGRATION_DATABASE_URL;
  const ssl = process.env.POSTGRES_DATABASE_SSL_ENABLED === 'true'
    ? { rejectUnauthorized: process.env.POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false' }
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
