import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { up as createUsers } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as createAuthTokens } from '../../../src/modules/auth/infrastructure/persistence/db/knex/migrations/auth_tokens/20260110020951_create_auth_tokens_table.js';
import { up as allowCliOAuthAuthorizationCode } from '../../../src/modules/auth/infrastructure/persistence/db/knex/migrations/auth_tokens/20260522000100_allow_cli_oauth_authorization_code.js';
import { up as alignAuthTokenTypes, down as rollbackAuthTokenTypes } from '../../../src/modules/auth/infrastructure/persistence/db/knex/migrations/auth_tokens/20260904000100_align_auth_token_types.js';
import { up as ensureAuthSessionTables } from '../../../src/modules/auth/infrastructure/persistence/db/knex/migrations/refresh_tokens/20260329000150_ensure_auth_session_tables.js';

const describePostgres = process.env.GAIA_RUN_POSTGRES_AUTH_TOKEN_TESTS === 'true'
  ? describe
  : describe.skip;

describePostgres('auth token type PostgreSQL migration compatibility', function () {
  this.timeout(30_000);
  let admin: Knex;
  let database: Knex;
  let schemaName: string;

  beforeEach(async () => {
    schemaName = `auth_token_types_test_${randomUUID().replaceAll('-', '')}`;
    admin = createPostgresClient();
    await admin.raw('CREATE SCHEMA ??', [schemaName]);
    database = createPostgresClient(schemaName);
    await createUsers(database);
    await createAuthTokens(database);
  });

  afterEach(async () => {
    await database?.destroy();
    if (admin && schemaName) await admin.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schemaName]);
    await admin?.destroy();
  });

  it('restores historical migration identity and advances to current token types', async () => {
    await allowCliOAuthAuthorizationCode(database);
    await insertToken(database, 'cli_operation_authorization');

    await alignAuthTokenTypes(database);
    await insertToken(database, 'identity_unlink');
    await insertToken(database, 'cli_operation_authorization');
    await expectInsertTypeToFail(database, 'unknown_token_type');
  });

  it('replays the missing CLI migration without narrowing consolidated token types', async () => {
    await insertToken(database, 'identity_unlink');
    await insertToken(database, 'cli_operation_authorization');
    const before = await database('auth_tokens').select('*').orderBy('id');

    await allowCliOAuthAuthorizationCode(database);
    await alignAuthTokenTypes(database);

    expect(await database('auth_tokens').select('*').orderBy('id')).to.deep.equal(before);
    await insertToken(database, 'cli_oauth_authorization_code');
    await expectInsertTypeToFail(database, 'unknown_token_type');
  });

  it('creates the current session schema for databases that only ran the legacy migration', async () => {
    await ensureAuthSessionTables(database);
    await ensureAuthSessionTables(database);

    expect(await database.schema.hasTable('auth_sessions')).to.equal(true);
    expect(await database.schema.hasTable('auth_refresh_tokens')).to.equal(true);
    expect(await database.schema.hasTable('oauth_authorization_codes')).to.equal(true);
    expect(await database.schema.hasColumn('auth_sessions', 'authenticationTenantId')).to.equal(true);
    expect(await database.schema.hasColumn('oauth_authorization_codes', 'authenticationTenantId')).to.equal(true);
  });

  it('preserves legacy token rows while adding current token types', async () => {
    await allowCliOAuthAuthorizationCode(database);
    await insertToken(database, 'cli_oauth_authorization_code');
    await alignAuthTokenTypes(database);
    expect(await database('auth_tokens').where({ type: 'cli_oauth_authorization_code' })).to.have.length(1);
    await insertToken(database, 'cli_operation_authorization');
    await rollbackAuthTokenTypes(database);
    expect(await database('auth_tokens')).to.have.length(2);
  });
});

async function insertToken(database: Knex, type: string): Promise<void> {
  await database('auth_tokens').insert({
    id: randomUUID(),
    tokenHash: Buffer.from(randomUUID()),
    type,
    expiresAt: new Date(Date.now() + 60_000),
  });
}

async function expectInsertTypeToFail(database: Knex, type: string): Promise<void> {
  let failure: unknown;
  try {
    await insertToken(database, type);
  } catch (error) {
    failure = error;
  }
  expect(failure).to.be.instanceOf(Error);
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
