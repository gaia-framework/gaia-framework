import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { up as createUsers } from '../../../../../user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import {
  up as createUserIdentities,
} from '../../../../../user/infrastructure/persistence/db/knex/migrations/user_identities/20260329000100_create_user_identities_table.js';
import {
  up as alignUserIdentityNamespaces,
} from '../../../../../user/infrastructure/persistence/db/knex/migrations/user_identities/20260904000100_align_user_identity_namespaces.js';
import {
  up as createAuthorizationSessions,
} from './migrations/refresh_tokens/20250623003825_create_refresh_tokens_table.js';

describe('Microsoft tenant schema migrations', () => {
  let database: Knex;

  beforeEach(async () => {
    database = createKnex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await createUsers(database);
    await database('users').insert({ id: 'user-1', status: 'active', role: 'user', type: 'user' });
  });

  afterEach(async () => database.destroy());

  it('creates identities with an explicit provider namespace', async () => {
    await createUserIdentities(database);
    await database('user_identities').insert([
      {
        id: 'ms-1',
        userId: 'user-1',
        provider: 'msentra',
        providerNamespace: 'entra-org:11111111-1111-1111-1111-111111111111',
        providerUserId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      },
      {
        id: 'google-1',
        userId: 'user-1',
        provider: 'google',
        providerNamespace: 'global',
        providerUserId: 'google-subject',
      },
    ]);

    const microsoft = await database('user_identities').where({ id: 'ms-1' }).first();
    const google = await database('user_identities').where({ id: 'google-1' }).first();
    expect(microsoft.providerNamespace).to.equal('entra-org:11111111-1111-1111-1111-111111111111');
    expect(microsoft.providerUserId).to.equal('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
    expect(google.providerNamespace).to.equal('global');
  });

  it('isolates equal Microsoft subject IDs by tenant namespace', async () => {
    await createUserIdentities(database);
    const base = { userId: 'user-1', provider: 'msentra', providerUserId: 'same-oid' };

    await database('user_identities').insert([
      { ...base, id: 'tenant-a', providerNamespace: 'entra-org:11111111-1111-1111-1111-111111111111' },
      { ...base, id: 'tenant-b', providerNamespace: 'entra-org:22222222-2222-2222-2222-222222222222' },
    ]);

    expect(await database('user_identities').where({ provider: 'msentra', providerUserId: 'same-oid' })).to.have.length(2);
    await expectDuplicateIdentity(database, {
      ...base,
      id: 'tenant-a-duplicate',
      providerNamespace: 'entra-org:11111111-1111-1111-1111-111111111111',
    });
  });

  it('repairs identities created before provider namespaces were introduced', async () => {
    await database.schema.createTable('user_identities', table => {
      table.string('id').primary();
      table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
      table.string('provider').notNullable();
      table.string('providerUserId').notNullable();
      table.string('email').nullable();
      table.unique(['provider', 'providerUserId']);
    });
    await database('user_identities').insert([
      { id: 'email-legacy', userId: 'user-1', provider: 'email', providerUserId: 'owner', email: 'owner@example.com' },
      { id: 'entra-legacy', userId: 'user-1', provider: 'msentra', providerUserId: 'same-oid' },
    ]);

    await alignUserIdentityNamespaces(database);

    expect((await database('user_identities').where({ id: 'email-legacy' }).first()).providerNamespace).to.equal('global');
    expect((await database('user_identities').where({ id: 'entra-legacy' }).first()).providerNamespace).to.equal('entra-consumer');
    await database('user_identities').insert({
      id: 'entra-other-tenant',
      userId: 'user-1',
      provider: 'msentra',
      providerNamespace: 'entra-org:11111111-1111-1111-1111-111111111111',
      providerUserId: 'same-oid',
    });
    expect(await database('user_identities').where({ provider: 'msentra', providerUserId: 'same-oid' })).to.have.length(2);
  });

  it('creates Microsoft session provenance in the original session schema', async () => {
    await createAuthorizationSessions(database);

    expect(await database.schema.hasColumn('auth_sessions', 'authenticationProvider')).to.equal(true);
    expect(await database.schema.hasColumn('auth_sessions', 'authenticationAccountType')).to.equal(true);
    expect(await database.schema.hasColumn('auth_sessions', 'authenticationTenantId')).to.equal(true);
    expect(await database.schema.hasColumn('oauth_authorization_codes', 'authenticationProvider')).to.equal(true);
    expect(await database.schema.hasColumn('oauth_authorization_codes', 'authenticationAccountType')).to.equal(true);
    expect(await database.schema.hasColumn('oauth_authorization_codes', 'authenticationTenantId')).to.equal(true);
    await database('auth_sessions').insert([
      sessionRow('non-microsoft-session', null),
      {
        ...sessionRow('qualified-session', 'msentra'),
        authenticationAccountType: 'organization',
        authenticationTenantId: '11111111-1111-1111-1111-111111111111',
      },
    ]);

    expect(await database('auth_sessions')).to.have.length(2);
  });

  it('requires a namespace for every identity', async () => {
    await createUserIdentities(database);
    await expectDuplicateIdentity(database, {
      id: 'missing-namespace',
      userId: 'user-1',
      provider: 'google',
      providerUserId: 'subject',
    });
  });
});

function sessionRow(id: string, authenticationProvider: string | null): Record<string, unknown> {
  const now = new Date('2026-08-22T12:00:00.000Z');
  return {
    id,
    userId: 'user-1',
    clientId: 'gaia-web',
    scope: 'openid profile offline_access',
    assuranceLevel: 'baseline',
    authenticationMethods: JSON.stringify(['federated']),
    authenticationProvider,
    authenticatedAt: now,
    authSessionVersion: 0,
    idleExpiresAt: new Date('2026-09-22T12:00:00.000Z'),
    absoluteExpiresAt: new Date('2026-11-22T12:00:00.000Z'),
    lastRefreshedAt: now,
    lastUsedAt: now,
  };
}

async function expectDuplicateIdentity(database: Knex, row: Record<string, unknown>): Promise<void> {
  let failure: unknown;
  try {
    await database('user_identities').insert(row);
  } catch (error) {
    failure = error;
  }
  expect(failure).to.be.instanceOf(Error);
}
