import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { up as createAuthorizationSessions } from '../../../src/modules/auth/infrastructure/persistence/db/knex/migrations/refresh_tokens/20250623003825_create_refresh_tokens_table.js';
import { up as createUsers } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as createUserIdentities } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/user_identities/20260329000100_create_user_identities_table.js';

const describePostgres = process.env.GAIA_RUN_POSTGRES_MICROSOFT_TENANT_TESTS === 'true'
  ? describe
  : describe.skip;

describePostgres('Microsoft tenant PostgreSQL schema', function () {
  this.timeout(30_000);
  let admin: Knex;
  let database: Knex;
  let schemaName: string;

  beforeEach(async () => {
    schemaName = `microsoft_tenant_test_${randomUUID().replaceAll('-', '')}`;
    admin = createPostgresClient();
    await admin.raw('CREATE SCHEMA ??', [schemaName]);
    database = createPostgresClient(schemaName);
    await createUsers(database);
    await database('users').insert({ id: 'user-1', status: 'active', role: 'user', type: 'user' });
    await createUserIdentities(database);
    await createAuthorizationSessions(database);
  });

  afterEach(async () => {
    await database?.destroy();
    if (admin && schemaName) await admin.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schemaName]);
    await admin?.destroy();
  });

  it('enforces provider namespaces and tenant-qualified Microsoft uniqueness', async () => {
    const base = {
      userId: 'user-1',
      provider: 'msentra',
      providerUserId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    };
    await database('user_identities').insert([
      { ...base, id: 'tenant-a', providerNamespace: 'entra-org:11111111-1111-1111-1111-111111111111' },
      { ...base, id: 'tenant-b', providerNamespace: 'entra-org:22222222-2222-2222-2222-222222222222' },
    ]);

    await expectRejected(database('user_identities').insert({
      id: 'invalid-microsoft',
      ...base,
      providerNamespace: 'global',
    }), 'user_identities_provider_namespace_check');
    await expectRejected(database('user_identities').insert({
      id: 'invalid-google',
      userId: 'user-1',
      provider: 'google',
      providerNamespace: 'entra-org:11111111-1111-1111-1111-111111111111',
      providerUserId: 'google-subject',
    }), 'user_identities_provider_namespace_check');
    await expectRejected(database('user_identities').insert({
      ...base,
      id: 'tenant-a-duplicate',
      providerNamespace: 'entra-org:11111111-1111-1111-1111-111111111111',
    }), 'user_identities_provider_namespace_user_unique');
  });

  it('does not treat a Microsoft email claim as the identity key', async () => {
    const providerNamespace = 'entra-org:11111111-1111-1111-1111-111111111111';
    await database('user_identities').insert([
      {
        id: 'entra-object-a',
        userId: 'user-1',
        provider: 'msentra',
        providerNamespace,
        providerUserId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        email: 'shared@example.com',
      },
      {
        id: 'entra-object-b',
        userId: 'user-1',
        provider: 'msentra',
        providerNamespace,
        providerUserId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        email: 'shared@example.com',
      },
    ]);

    expect(await database('user_identities').where({ provider: 'msentra', email: 'shared@example.com' }))
      .to.have.length(2);
  });

  it('enforces complete Microsoft session and authorization-code provenance', async () => {
    const sourceSessionId = randomUUID();
    await database('auth_sessions').insert(sessionRow(sourceSessionId));
    await expectRejected(database('auth_sessions').insert({
      ...sessionRow(randomUUID()),
      authenticationProvider: 'msentra',
    }), 'auth_sessions_microsoft_provenance_check');
    await expectRejected(database('auth_sessions').insert({
      ...sessionRow(randomUUID()),
      authenticationProvider: 'msentra',
      authenticationAccountType: 'organization',
      authenticationTenantId: 'not-a-tenant',
    }), 'auth_sessions_microsoft_provenance_check');
    await expectRejected(database('auth_sessions').insert({
      ...sessionRow(randomUUID()),
      authenticationProvider: 'msentra',
      authenticationAccountType: 'personal',
      authenticationTenantId: '11111111-1111-1111-1111-111111111111',
    }), 'auth_sessions_microsoft_provenance_check');
    await database('auth_sessions').insert({
      ...sessionRow(randomUUID()),
      authenticationProvider: 'msentra',
      authenticationAccountType: 'personal',
      authenticationTenantId: '9188040d-6c67-4c5b-b112-36a304b66dad',
    });

    await expectRejected(database('oauth_authorization_codes').insert({
      id: randomUUID(),
      codeHash: 'invalid-code',
      userId: 'user-1',
      sourceSessionId,
      clientId: 'gaia-cli',
      redirectUri: 'http://127.0.0.1:43210/callback',
      codeChallenge: 'challenge',
      codeChallengeMethod: 'S256',
      scope: 'openid profile offline_access',
      assuranceLevel: 'baseline',
      authenticationMethods: JSON.stringify(['federated']),
      authenticationProvider: 'google',
      authenticationAccountType: 'organization',
      authenticationTenantId: '11111111-1111-1111-1111-111111111111',
      authenticatedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
    }), 'oauth_authorization_codes_microsoft_provenance_check');
  });
});

function sessionRow(id: string): Record<string, unknown> {
  const now = new Date();
  return {
    id,
    userId: 'user-1',
    clientId: 'gaia-web',
    scope: 'openid profile offline_access',
    assuranceLevel: 'baseline',
    authenticationMethods: JSON.stringify(['federated']),
    authenticatedAt: now,
    authSessionVersion: 0,
    idleExpiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
    absoluteExpiresAt: new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000),
    lastRefreshedAt: now,
    lastUsedAt: now,
  };
}

async function expectRejected(query: PromiseLike<unknown>, expectedConstraint: string): Promise<void> {
  let failure: unknown;
  try {
    await query;
  } catch (error) {
    failure = error;
  }
  expect(failure).to.be.instanceOf(Error);
  expect((failure as Error).message).to.include(expectedConstraint);
}

function createPostgresClient(searchPath?: string): Knex {
  const connectionString = process.env.POSTGRES_INTEGRATION_DATABASE_URL;
  if (!connectionString) throw new Error('POSTGRES_INTEGRATION_DATABASE_URL is required.');
  return createKnex({
    client: 'pg',
    connection: { connectionString, ssl: false },
    ...(searchPath ? { searchPath: [searchPath] } : {}),
    pool: { min: 0, max: 2 },
  });
}
