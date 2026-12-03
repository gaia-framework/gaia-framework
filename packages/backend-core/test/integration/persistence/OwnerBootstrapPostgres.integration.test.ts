import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import bcrypt from 'bcrypt';
import createKnex, { type Knex } from 'knex';
import type {
  InitialOwnerCandidate,
  OwnerSignInCapabilities,
} from '../../../src/modules/user/domain/models/OwnerBootstrap.js';
import { KnexUserDao } from '../../../src/modules/user/infrastructure/persistence/dao/knex/KnexUserDao.js';
import { KnexUserAuthenticatorDao } from '../../../src/modules/user/infrastructure/persistence/dao/knex/KnexUserAuthenticatorDao.js';
import { KnexUserIdentityDao } from '../../../src/modules/user/infrastructure/persistence/dao/knex/KnexUserIdentityDao.js';
import { up as createOwnerBootstrap, down as dropOwnerBootstrap } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/owner_bootstrap/20260814000100_create_owner_bootstrap_table.js';
import { up as createAuthenticators, down as dropAuthenticators } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/user_authenticators/20260331000100_create_user_authenticators_table.js';
import { up as createIdentities, down as dropIdentities } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/user_identities/20260329000100_create_user_identities_table.js';
import { up as createUsers, down as dropUsers } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as addUserVersion, down as dropUserVersion } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20260801000200_add_user_state_version.js';
import { up as createAllowedUsers, down as dropAllowedUsers } from '../../../src/modules/auth/infrastructure/persistence/db/knex/migrations/allowed_users/20250623005103_create_allowed_users_table.js';
import { up as createRefreshTokens, down as dropRefreshTokens } from '../../../src/modules/auth/infrastructure/persistence/db/knex/migrations/refresh_tokens/20250623003825_create_refresh_tokens_table.js';
import { up as createAuthTokens, down as dropAuthTokens } from '../../../src/modules/auth/infrastructure/persistence/db/knex/migrations/auth_tokens/20260110020951_create_auth_tokens_table.js';
import { up as createRecoveryRequests, down as dropRecoveryRequests } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/account_access_recovery_requests/20260406000100_create_account_access_recovery_requests_table.js';
import { up as addRecoveryClaims, down as dropRecoveryClaims } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/account_access_recovery_requests/20260801000100_add_recovery_operation_claims.js';
import { OwnerBootstrapRepositoryImpl } from '../../../src/modules/user/infrastructure/persistence/repositories/OwnerBootstrapRepositoryImpl.js';
import { up as createSecurityEvents, down as dropSecurityEvents } from '../../../src/core/infrastructure/persistence/db/knex/migrations/security_events/20260330001000_create_security_events_table.js';

const describePostgres = process.env.GAIA_RUN_POSTGRES_OWNER_BOOTSTRAP_TESTS === 'true'
  ? describe
  : describe.skip;
const capabilities: OwnerSignInCapabilities = {
  email: true,
  msentra: true,
  apple: true,
  google: true,
  passkey: { enabled: true, allowedAaguids: null },
};

const repository = (database: Knex) => new OwnerBootstrapRepositoryImpl(database, capabilities);
const userDao = (database: Knex) => new KnexUserDao(database, capabilities);
const identityDao = (database: Knex) => new KnexUserIdentityDao(database, capabilities);
const authenticatorDao = (database: Knex) => new KnexUserAuthenticatorDao(database, capabilities);

describePostgres('owner bootstrap PostgreSQL authority', function () {
  this.timeout(30_000);
  let admin: Knex;
  let firstDatabase: Knex;
  let secondDatabase: Knex;
  let schemaName: string;

  beforeEach(async () => {
    schemaName = `owner_bootstrap_${randomUUID().replaceAll('-', '')}`;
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

  it('serializes equivalent bootstrap attempts across database connections', async () => {
    const outcomes = await Promise.allSettled([
      repository(firstDatabase).bootstrap(candidate('owner-1', 'owner@example.com')),
      repository(secondDatabase).bootstrap(candidate('owner-2', 'OWNER@example.com')),
    ]);

    expect(outcomes.every(outcome => outcome.status === 'fulfilled')).to.equal(true);
    expect(await firstDatabase('users').where({ role: 'owner' })).to.have.length(1);
    expect(await firstDatabase('allowed_users').where({ email: 'owner@example.com' })).to.have.length(1);
    expect(await firstDatabase('security_events').where({ eventType: 'owner_bootstrap_completed' })).to.have.length(1);
  });

  it('rejects a conflicting concurrent configuration and preserves one authority', async () => {
    const outcomes = await Promise.allSettled([
      repository(firstDatabase).bootstrap(candidate('owner-1', 'first@example.com')),
      repository(secondDatabase).bootstrap(candidate('owner-2', 'second@example.com')),
    ]);

    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).to.have.length(1);
    expect(outcomes.filter(outcome => outcome.status === 'rejected')).to.have.length(1);
    expect(await firstDatabase('users').where({ role: 'owner' })).to.have.length(1);
  });

  it('rejects a concurrent bootstrap with the same email and a different password', async () => {
    const outcomes = await Promise.allSettled([
      repository(firstDatabase).bootstrap(candidate('owner-1', 'owner@example.com', 'first-password')),
      repository(secondDatabase).bootstrap(candidate('owner-2', 'OWNER@example.com', 'different-password')),
    ]);

    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).to.have.length(1);
    expect(outcomes.filter(outcome => outcome.status === 'rejected')).to.have.length(1);
    expect(await firstDatabase('users').where({ role: 'owner' })).to.have.length(1);
  });

  it('serializes owner promotions through the bootstrap authority row', async () => {
    await repository(firstDatabase).bootstrap(candidate('owner-1', 'owner@example.com'));
    const promotedCandidate = candidate('user-2', 'second@example.com');
    promotedCandidate.user.role = 'user';
    await seedOwner(firstDatabase, promotedCandidate);
    const promotedUser = await userDao(secondDatabase).findByUserId('user-2');
    promotedUser!.role = 'owner';

    const blocker = await firstDatabase.transaction();
    await blocker('owner_bootstrap').where({ id: 'primary' }).forUpdate().first();
    let settled = false;
    const promotion = userDao(secondDatabase).save(promotedUser!).finally(() => { settled = true; });
    await delay(100);
    const settledWhileLocked = settled;
    await blocker.commit();
    await promotion;
    expect(settledWhileLocked).to.equal(false);
    expect((await userDao(firstDatabase).findByUserId('user-2'))?.role).to.equal('owner');
  });

  it('locks before classifying credential removal against concurrent role changes', async () => {
    await repository(firstDatabase).bootstrap(candidate('owner-1', 'owner@example.com'));
    const blocker = await firstDatabase.transaction();
    await blocker('owner_bootstrap').where({ id: 'primary' }).forUpdate().first();
    let settled = false;
    const removal = identityDao(secondDatabase)
      .delete('identity-owner-1')
      .finally(() => { settled = true; });
    await delay(100);
    const settledWhileLocked = settled;
    await blocker.commit();
    await expectRejected(removal, 'At least one active owner');
    expect(settledWhileLocked).to.equal(false);
    expect(await firstDatabase('user_identities').where({ id: 'identity-owner-1' })).to.have.length(1);
  });

  it('rolls back a guarded final-owner purge and supports schema rollback', async () => {
    await repository(firstDatabase).bootstrap(candidate('owner-1', 'owner@example.com'));
    await firstDatabase.schema.createTable('api_keys', table => {
      table.string('id').primary();
      table.string('userId').notNullable();
    });
    await firstDatabase('api_keys').insert({ id: 'key-1', userId: 'owner-1' });

    await expectRejected(
      userDao(firstDatabase).purgeAndDeleteUser('owner-1'),
      'At least one active owner',
    );
    expect(await firstDatabase('users').where({ id: 'owner-1' })).to.have.length(1);
    expect(await firstDatabase('api_keys').where({ id: 'key-1' })).to.have.length(1);

    await firstDatabase.schema.dropTable('api_keys');
    await migrateDown(firstDatabase);
    expect(await firstDatabase.schema.hasTable('owner_bootstrap')).to.equal(false);
  });

  it('keeps one usable owner when two owner reductions race', async () => {
    await repository(firstDatabase).bootstrap(candidate('owner-1', 'first@example.com'));
    await seedOwner(firstDatabase, candidate('owner-2', 'second@example.com'));
    const firstOwner = await userDao(firstDatabase).findByUserId('owner-1');
    const secondOwner = await userDao(secondDatabase).findByUserId('owner-2');
    firstOwner!.role = 'admin';
    secondOwner!.status = 'pending_deletion';

    const outcomes = await Promise.allSettled([
      userDao(firstDatabase).save(firstOwner!),
      userDao(secondDatabase).save(secondOwner!),
    ]);

    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).to.have.length(1);
    expect(outcomes.filter(outcome => outcome.status === 'rejected')).to.have.length(1);
    expect((await repository(firstDatabase).inspect()).hasActiveSignInCapableOwner)
      .to.equal(true);
  });

  it('keeps one primary sign-in method when identity removal and passkey revocation race', async () => {
    await repository(firstDatabase).bootstrap(candidate('owner-1', 'owner@example.com'));
    await firstDatabase('user_authenticators').insert({
      id: 'passkey-1',
      userId: 'owner-1',
      type: 'webauthn',
      credentialId: 'credential-1',
      publicKey: 'public-key',
      signCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const outcomes = await Promise.allSettled([
      identityDao(firstDatabase).delete('identity-owner-1'),
      authenticatorDao(secondDatabase).revoke('passkey-1', new Date()),
    ]);

    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).to.have.length(1);
    expect(outcomes.filter(outcome => outcome.status === 'rejected')).to.have.length(1);
    expect((await repository(firstDatabase).inspect()).hasActiveSignInCapableOwner)
      .to.equal(true);
  });

  it('serializes maintenance-style owner purges and retains the final owner data', async () => {
    await repository(firstDatabase).bootstrap(candidate('owner-1', 'first@example.com'));
    await seedOwner(firstDatabase, candidate('owner-2', 'second@example.com'));
    await firstDatabase.schema.createTable('api_keys', table => {
      table.string('id').primary();
      table.string('userId').notNullable();
    });
    await firstDatabase('api_keys').insert([
      { id: 'key-1', userId: 'owner-1' },
      { id: 'key-2', userId: 'owner-2' },
    ]);

    const outcomes = await Promise.allSettled([
      userDao(firstDatabase).purgeAndDeleteUser('owner-1'),
      userDao(secondDatabase).purgeAndDeleteUser('owner-2'),
    ]);

    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).to.have.length(1);
    expect(outcomes.filter(outcome => outcome.status === 'rejected')).to.have.length(1);
    const remainingOwner = await firstDatabase('users').where({ role: 'owner' }).first('id');
    expect(remainingOwner).to.not.be.undefined;
    expect(await firstDatabase('api_keys').where({ userId: remainingOwner.id })).to.have.length(1);
  });

  it('allows exactly one concurrent offline password reset candidate to win', async () => {
    await repository(firstDatabase).bootstrap(candidate('owner-1', 'owner@example.com'));
    const firstTarget = await repository(firstDatabase).inspectPasswordResetTarget('owner@example.com');
    const secondTarget = await repository(secondDatabase).inspectPasswordResetTarget('OWNER@example.com');

    const outcomes = await Promise.allSettled([
      repository(firstDatabase).resetPassword({
        ...firstTarget,
        email: 'owner@example.com',
        newPasswordHash: bcrypt.hashSync('first-new-password', 4),
      }),
      repository(secondDatabase).resetPassword({
        ...secondTarget,
        email: 'owner@example.com',
        newPasswordHash: bcrypt.hashSync('second-new-password', 4),
      }),
    ]);

    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).to.have.length(1);
    expect(outcomes.filter(outcome => outcome.status === 'rejected')).to.have.length(1);
    expect((await firstDatabase('users').where({ id: 'owner-1' }).first()).authSessionVersion).to.equal(1);
    expect(await firstDatabase('security_events').where({ eventType: 'owner_password_reset_offline' })).to.have.length(1);
  });
});

function candidate(id: string, email: string, password = 'bootstrap-password'): InitialOwnerCandidate {
  const now = new Date();
  const normalizedEmail = email.toLowerCase();
  return {
    user: {
      id,
      email: normalizedEmail,
      name: 'owner',
      status: 'active',
      role: 'owner',
      type: 'user',
      servicePurpose: null,
      createdAt: now,
      updatedAt: now,
      stateVersion: 0,
    },
    identity: {
      id: `identity-${id}`,
      userId: id,
      provider: 'email',
      providerNamespace: 'global',
      providerUserId: normalizedEmail,
      email: normalizedEmail,
      passwordHash: bcrypt.hashSync(password, 4),
      verifiedAt: now,
      createdAt: now,
      updatedAt: now,
    },
    password,
  };
}

async function seedOwner(database: Knex, owner: InitialOwnerCandidate): Promise<void> {
  await database('users').insert({
    id: owner.user.id,
    email: owner.user.email,
    name: owner.user.name,
    status: owner.user.status,
    role: owner.user.role,
    type: owner.user.type,
    servicePurpose: owner.user.servicePurpose,
    createdAt: owner.user.createdAt,
    updatedAt: owner.user.updatedAt,
    stateVersion: owner.user.stateVersion,
  });
  await database('user_identities').insert({
    id: owner.identity.id,
    userId: owner.identity.userId,
    provider: owner.identity.provider,
    providerNamespace: owner.identity.providerNamespace,
    providerUserId: owner.identity.providerUserId,
    email: owner.identity.email,
    passwordHash: owner.identity.passwordHash,
    verifiedAt: owner.identity.verifiedAt,
    createdAt: owner.identity.createdAt,
    updatedAt: owner.identity.updatedAt,
  });
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function migrateUp(database: Knex): Promise<void> {
  await createUsers(database);
  await createAllowedUsers(database);
  await addUserVersion(database);
  await createIdentities(database);
  await createAuthenticators(database);
  await createSecurityEvents(database);
  await createRefreshTokens(database);
  await createAuthTokens(database);
  await createRecoveryRequests(database);
  await addRecoveryClaims(database);
  await createOwnerBootstrap(database);
}

async function migrateDown(database: Knex): Promise<void> {
  await dropOwnerBootstrap(database);
  await dropRecoveryClaims(database);
  await dropRecoveryRequests(database);
  await dropAuthTokens(database);
  await dropRefreshTokens(database);
  await dropSecurityEvents(database);
  await dropAuthenticators(database);
  await dropIdentities(database);
  await dropUserVersion(database);
  await dropAllowedUsers(database);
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

async function expectRejected(promise: Promise<unknown>, message: string): Promise<void> {
  try {
    await promise;
    expect.fail('Expected promise to reject');
  } catch (error) {
    expect(error).to.be.instanceOf(Error).and.have.property('message').that.includes(message);
  }
}
