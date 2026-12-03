import { expect } from 'chai';
import bcrypt from 'bcrypt';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import createKnex, { type Knex } from 'knex';
import { up as createUsers, down as dropUsers } from '../db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as addUserVersion, down as dropUserVersion } from '../db/knex/migrations/users/20260801000200_add_user_state_version.js';
import { up as createIdentities, down as dropIdentities } from '../db/knex/migrations/user_identities/20260329000100_create_user_identities_table.js';
import { up as createAuthenticators, down as dropAuthenticators } from '../db/knex/migrations/user_authenticators/20260331000100_create_user_authenticators_table.js';
import { up as createSecurityEvents, down as dropSecurityEvents } from '../../../../../core/infrastructure/persistence/db/knex/migrations/security_events/20260330001000_create_security_events_table.js';
import { up as createOwnerBootstrap, down as dropOwnerBootstrap } from '../db/knex/migrations/owner_bootstrap/20260814000100_create_owner_bootstrap_table.js';
import { up as createAllowedUsers, down as dropAllowedUsers } from '../../../../auth/infrastructure/persistence/db/knex/migrations/allowed_users/20250623005103_create_allowed_users_table.js';
import type {
  InitialOwnerCandidate,
  OwnerSignInCapabilities,
} from '../../../domain/models/OwnerBootstrap.js';
import { OwnerBootstrapRepositoryImpl } from './OwnerBootstrapRepositoryImpl.js';
import { KnexUserDao } from '../dao/knex/KnexUserDao.js';
import { up as createRealtime } from '../../../../../core/infrastructure/persistence/db/knex/migrations/realtime/20260516000100_create_realtime_tables.js';
import { up as createVoice } from '../../../../../core/infrastructure/persistence/db/knex/migrations/realtime/20260910000100_add_live_voice_state.js';
import { up as createVoiceDeletions } from '../../../../../core/infrastructure/persistence/db/knex/migrations/realtime/20260911000200_add_voice_deletion_markers.js';
import { KnexUserIdentityDao } from '../dao/knex/KnexUserIdentityDao.js';
import { KnexUserAuthenticatorDao } from '../dao/knex/KnexUserAuthenticatorDao.js';
import { up as createRefreshTokens, down as dropRefreshTokens } from '../../../../auth/infrastructure/persistence/db/knex/migrations/refresh_tokens/20250623003825_create_refresh_tokens_table.js';
import { up as createAuthTokens, down as dropAuthTokens } from '../../../../auth/infrastructure/persistence/db/knex/migrations/auth_tokens/20260110020951_create_auth_tokens_table.js';
import { up as createRecoveryRequests, down as dropRecoveryRequests } from '../db/knex/migrations/account_access_recovery_requests/20260406000100_create_account_access_recovery_requests_table.js';
import { up as addRecoveryClaims, down as dropRecoveryClaims } from '../db/knex/migrations/account_access_recovery_requests/20260801000100_add_recovery_operation_claims.js';

describe('owner bootstrap authority', () => {
  const capabilities = allSignInCapabilities();
  let database: Knex;
  let repository: OwnerBootstrapRepositoryImpl;

  beforeEach(async () => {
    database = createKnex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });

    await database.raw('PRAGMA foreign_keys = ON');
    await migrateUp(database);

    repository = new OwnerBootstrapRepositoryImpl(database, capabilities);
  });

  afterEach(async () => database.destroy());

  it('purges only the deleted account voice sessions and retains evidence for local spool cleanup', async () => {
    await createRealtime(database);
    await createVoice(database);
    await createVoiceDeletions(database);

    for (const id of ['removed-user', 'retained-user']) {
      await database('users').insert(baseUser(id, `${id}@example.com`, 'user', new Date()));
      await database('realtime_sessions').insert({
        id,
        userId: id,
        conversationId: 'conversation',
        provider: 'openai'
      });
      await database('voice_sessions').insert({
        sessionId: id,
        userId: id,
        conversationId: 'conversation',
        ownerId: 'instance',
        status: 'closed',
        epoch: 1,
        generation: 1,
        leaseExpiresAt: 0,
        state: '{}'
      });
    }

    await new KnexUserDao(database, capabilities).purgeAndDeleteUser('removed-user');

    expect(await database('voice_sessions').pluck('sessionId')).to.deep.equal(['retained-user']);
    expect(await database('realtime_sessions').pluck('id')).to.deep.equal(['retained-user']);
    expect(await database('voice_session_deletions').pluck('sessionId')).to.deep.equal(['removed-user']);
  });

  it('creates and permanently seals the initial owner atomically', async () => {
    const result = await repository.bootstrap(candidate('owner-1', 'owner@example.com'));

    expect(result).to.deep.equal({ status: 'created', userId: 'owner-1' });

    const inspection = await repository.inspect();

    expect(inspection.bootstrap.completedAt).to.be.instanceOf(Date);
    expect(inspection.bootstrap.initialOwnerUserId).to.equal('owner-1');
    expect(inspection.hasActiveSignInCapableOwner).to.equal(true);
    expect(await database('allowed_users').where({ email: 'owner@example.com' })).to.have.length(1);
    expect(await database('security_events').where({ eventType: 'owner_bootstrap_completed' })).to.have.length(1);
  });

  it('seals an existing installation against its oldest owner', async () => {
    await seedOwner(database, 'owner-2', 'later@example.com', new Date('2026-01-02T00:00:00Z'));
    await seedOwner(database, 'owner-1', 'first@example.com', new Date('2026-01-01T00:00:00Z'));

    expect(await repository.bootstrap()).to.deep.equal({
      status: 'sealed_existing_owner',
      userId: 'owner-1',
    });
    expect(await database('allowed_users').where({ email: 'first@example.com' })).to.have.length(1);
  });

  it('allowlists a verified federated identity when an existing owner has no user email', async () => {
    const createdAt = new Date('2026-01-01T00:00:00Z');

    await database('users').insert(baseUser('owner-1', null, 'owner', createdAt));
    await database('user_identities').insert({
      id: 'identity-owner-1',
      userId: 'owner-1',
      provider: 'msentra',
      providerNamespace: 'entra-org:11111111-1111-1111-1111-111111111111',
      providerUserId: 'entra-owner-1',
      email: 'federated-owner@example.com',
      verifiedAt: createdAt,
      createdAt,
      updatedAt: createdAt,
    });

    expect(await repository.bootstrap()).to.deep.equal({
      status: 'sealed_existing_owner',
      userId: 'owner-1',
    });
    expect(await database('allowed_users').where({ email: 'federated-owner@example.com' }))
      .to.have.length(1);
  });

  it('accepts an equivalent concurrent winner and rejects a different candidate', async () => {
    await repository.bootstrap(candidate('owner-1', 'owner@example.com'));

    expect(await repository.bootstrap(candidate('owner-2', 'OWNER@example.com'))).to.deep.equal({
      status: 'completed_concurrently',
      userId: 'owner-1',
    });

    await expectRejected(repository.bootstrap(candidate('owner-3', 'other@example.com')), 'different initial owner configuration');
  });

  it('rejects a concurrent candidate with the same email and a different password', async () => {
    await repository.bootstrap(candidate('owner-1', 'owner@example.com', 'first-password'));

    await expectRejected(
      repository.bootstrap(candidate('owner-2', 'OWNER@example.com', 'different-password')),
      'different initial owner configuration',
    );
  });

  it('does not count credentials for disabled authentication methods', async () => {
    const emailOnlyRepository = new OwnerBootstrapRepositoryImpl(database, {
      email: false,
      msentra: false,
      apple: false,
      google: false,
      passkey: { enabled: false, allowedAaguids: null },
    });

    await repository.bootstrap(candidate('owner-1', 'owner@example.com'));

    expect((await emailOnlyRepository.inspect()).hasActiveSignInCapableOwner).to.equal(false);
  });

  it('accepts a verified Google identity as the sole enabled owner sign-in method', async () => {
    await repository.bootstrap(candidate('owner-1', 'owner@example.com'));
    await database('user_identities').where({ userId: 'owner-1' }).del();
    await database('user_identities').insert({
      id: 'google-owner-identity',
      userId: 'owner-1',
      provider: 'google',
      providerNamespace: 'global',
      providerUserId: 'google-owner-subject',
      email: 'owner@example.com',
      verifiedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const googleOnlyRepository = new OwnerBootstrapRepositoryImpl(database, {
      email: false,
      msentra: false,
      apple: false,
      google: true,
      passkey: { enabled: false, allowedAaguids: null },
    });

    expect((await googleOnlyRepository.inspect()).hasActiveSignInCapableOwner).to.equal(true);
  });

  it('counts only passkeys accepted by the configured authenticator policy', async () => {
    await repository.bootstrap(candidate('owner-1', 'owner@example.com'));
    await database('user_identities').where({ userId: 'owner-1' }).del();
    await database('user_authenticators').insert({
      id: 'passkey-1',
      userId: 'owner-1',
      type: 'webauthn',
      credentialId: 'credential-1',
      publicKey: 'public-key',
      aaguid: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
      signCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const withAaguids = (allowedAaguids: string[]) => new OwnerBootstrapRepositoryImpl(database, {
      email: false,
      msentra: false,
      apple: false,
      google: false,
      passkey: { enabled: true, allowedAaguids },
    });

    expect((await withAaguids(['ffffffff-ffff-ffff-ffff-ffffffffffff']).inspect())
      .hasActiveSignInCapableOwner).to.equal(false);
    expect((await withAaguids(['aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee']).inspect())
      .hasActiveSignInCapableOwner).to.equal(true);
  });

  it('rejects a configured email already owned by a non-owner', async () => {
    await database('users').insert(baseUser('user-1', 'taken@example.com', 'user'));
    await expectRejected(repository.bootstrap(candidate('owner-1', 'taken@example.com')), 'already belongs to another account');

    expect((await repository.inspect()).bootstrap.completedAt).to.be.null;
  });

  it('rolls back when owner creation fails', async () => {
    await database.raw(`
      CREATE TRIGGER reject_owner_insert
      BEFORE INSERT ON users
      WHEN NEW.role = 'owner'
      BEGIN
        SELECT RAISE(ABORT, 'injected owner failure');
      END
    `);

    await expectRejected(repository.bootstrap(candidate('owner-1', 'owner@example.com')), 'injected owner failure');
    await expectUnsealed(database);
  });

  it('rolls back owner and identity creation when marker sealing fails', async () => {
    await database.raw(`
      CREATE TRIGGER reject_bootstrap_seal
      BEFORE UPDATE ON owner_bootstrap
      WHEN NEW.completedAt IS NOT NULL
      BEGIN
        SELECT RAISE(ABORT, 'injected marker failure');
      END
    `);

    await expectRejected(repository.bootstrap(candidate('owner-1', 'owner@example.com')), 'injected marker failure');
    await expectUnsealed(database);
  });

  it('rolls back a sealed result when the security audit cannot be recorded', async () => {
    await database.raw(`
      CREATE TRIGGER reject_bootstrap_audit
      BEFORE INSERT ON security_events
      WHEN NEW.eventType = 'owner_bootstrap_completed'
      BEGIN
        SELECT RAISE(ABORT, 'injected audit failure');
      END
    `);

    await expectRejected(repository.bootstrap(candidate('owner-1', 'owner@example.com')), 'injected audit failure');
    await expectUnsealed(database);
  });

  it('prevents demoting, deleting, or removing sign-in authority from the final owner', async () => {
    await repository.bootstrap(candidate('owner-1', 'owner@example.com'));

    const userDao = new KnexUserDao(database, capabilities);
    const identityDao = new KnexUserIdentityDao(database, capabilities);
    const owner = await userDao.findByUserId('owner-1');

    expect(owner).to.not.be.null;

    owner!.role = 'admin';

    await expectRejected(userDao.save(owner!), 'At least one active owner');

    owner!.role = 'owner';
    owner!.type = 'service';

    await expectRejected(userDao.save(owner!), 'At least one active owner');

    owner!.type = 'user';

    await expectRejected(userDao.deleteUser('owner-1'), 'At least one active owner');
    await expectRejected(identityDao.delete('identity-owner-1'), 'At least one active owner');
  });

  it('allows owner removal when another active sign-in-capable owner remains', async () => {
    await repository.bootstrap(candidate('owner-1', 'owner@example.com'));
    await seedOwner(database, 'owner-2', 'second@example.com', new Date());
    await new KnexUserDao(database, capabilities).deleteUser('owner-1');

    expect(await database('users').where({ id: 'owner-1' }).first()).to.be.undefined;
    expect((await repository.inspect()).hasActiveSignInCapableOwner).to.equal(true);
  });

  it('rolls back owner-owned data when deleting the final owner is rejected', async () => {
    await repository.bootstrap(candidate('owner-1', 'owner@example.com'));
    await database.schema.createTable('api_keys', table => {
      table.string('id').primary();
      table.string('userId').notNullable();
    });
    await database('api_keys').insert({ id: 'key-1', userId: 'owner-1' });

    await expectRejected(
      new KnexUserDao(database, capabilities).purgeAndDeleteUser('owner-1'),
      'At least one active owner',
    );

    expect(await database('users').where({ id: 'owner-1' })).to.have.length(1);
    expect(await database('api_keys').where({ id: 'key-1' })).to.have.length(1);
  });

  it('protects a passkey-only final owner from authenticator revocation', async () => {
    await repository.bootstrap(candidate('owner-1', 'owner@example.com'));
    await database('user_identities').where({ userId: 'owner-1' }).del();
    await database('user_authenticators').insert({
      id: 'passkey-1',
      userId: 'owner-1',
      type: 'webauthn',
      credentialId: 'credential-1',
      publicKey: 'public-key',
      signCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await expectRejected(
      new KnexUserAuthenticatorDao(database, capabilities).revoke('passkey-1', new Date()),
      'At least one active owner',
    );
  });

  it('recovers one new owner without reopening the sealed bootstrap', async () => {
    await repository.bootstrap(candidate('owner-1', 'owner@example.com'));
    await database('users').where({ id: 'owner-1' }).del();

    const completedAt = (await repository.inspect()).bootstrap.completedAt;

    const recovered = await repository.recover(candidate('owner-2', 'recovered@example.com'));

    expect(recovered.id).to.equal('owner-2');
    expect((await repository.inspect()).bootstrap.completedAt?.toISOString()).to.equal(completedAt?.toISOString());
    expect(await database('allowed_users').where({ email: 'recovered@example.com' })).to.have.length(1);
    expect(await database('security_events').where({ eventType: 'owner_break_glass_recovered' })).to.have.length(1);

    await expectRejected(repository.recover(candidate('owner-3', 'another@example.com')), 'active owner can still sign in');
  });

  it('resets an existing owner password and invalidates active session authority atomically', async () => {
    await repository.bootstrap(candidate('owner-1', 'owner@example.com'));

    const completedAt = (await repository.inspect()).bootstrap.completedAt;
    const now = new Date();

    await seedAuthorizationSession(database, 'session-1', 'refresh-1', 'owner-1', now);
    await database('auth_tokens').insert({
      id: 'auth-1',
      userId: 'owner-1',
      tokenHash: Buffer.from('token'),
      type: 'password_reset',
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
    });
    await database('account_access_recovery_requests').insert({
      id: 'recovery-1',
      userId: 'owner-1',
      email: 'owner@example.com',
      recoveryType: 'email',
      requiresAdminApproval: false,
      availableAt: now,
      expiresAt: new Date(now.getTime() + 60_000),
      operationToken: 'operation',
      operationExpiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
      updatedAt: now,
    });

    const target = await repository.inspectPasswordResetTarget('OWNER@example.com');
    const newPasswordHash = bcrypt.hashSync('new-owner-password', 4);

    await repository.resetPassword({ ...target, email: 'owner@example.com', newPasswordHash });

    const owner = await database('users').where({ id: 'owner-1' }).first();
    const identity = await database('user_identities').where({ id: 'identity-owner-1' }).first();

    expect(owner.authSessionVersion).to.equal(1);
    expect(owner.role).to.equal('owner');
    expect(await bcrypt.compare('new-owner-password', identity.passwordHash)).to.equal(true);
    expect((await database('auth_refresh_tokens').where({ id: 'refresh-1' }).first()).revokedAt).to.not.be.null;
    expect((await database('auth_tokens').where({ id: 'auth-1' }).first()).revokedAt).to.not.be.null;

    const recovery = await database('account_access_recovery_requests').where({ id: 'recovery-1' }).first();

    expect(recovery.canceledAt).to.not.be.null;
    expect(recovery.operationToken).to.be.null;
    expect((await repository.inspect()).bootstrap.completedAt?.toISOString()).to.equal(completedAt?.toISOString());
    expect(await database('security_events').where({ eventType: 'owner_password_reset_offline' })).to.have.length(1);
  });

  it('rejects a stale concurrent owner password reset candidate', async () => {
    await repository.bootstrap(candidate('owner-1', 'owner@example.com'));

    const first = await repository.inspectPasswordResetTarget('owner@example.com');
    const second = await repository.inspectPasswordResetTarget('owner@example.com');

    await repository.resetPassword({
      ...first,
      email: 'owner@example.com',
      newPasswordHash: bcrypt.hashSync('first-new-password', 4),
    });
    await expectRejected(
      repository.resetPassword({
        ...second,
        email: 'owner@example.com',
        newPasswordHash: bcrypt.hashSync('second-new-password', 4),
      }),
      'changed concurrently'
    );

    expect(await database('security_events').where({ eventType: 'owner_password_reset_offline' })).to.have.length(1);
  });

  it('rolls back the password, session version, and revocations when reset auditing fails', async () => {
    await repository.bootstrap(candidate('owner-1', 'owner@example.com'));

    const target = await repository.inspectPasswordResetTarget('owner@example.com');
    const identityBefore = await database('user_identities').where({ id: target.identityId }).first();
    const now = new Date();

    await seedAuthorizationSession(database, 'session-audit', 'refresh-audit', target.userId, now);
    await database.raw(`
      CREATE TRIGGER reject_owner_password_reset_audit
      BEFORE INSERT ON security_events
      WHEN NEW.eventType = 'owner_password_reset_offline'
      BEGIN
        SELECT RAISE(ABORT, 'injected reset audit failure');
      END;
    `);

    await expectRejected(
      repository.resetPassword({
        ...target,
        email: 'owner@example.com',
        newPasswordHash: bcrypt.hashSync('replacement-password', 4),
      }),
      'injected reset audit failure'
    );

    const ownerAfter = await database('users').where({ id: target.userId }).first();
    const identityAfter = await database('user_identities').where({ id: target.identityId }).first();
    const refreshAfter = await database('auth_refresh_tokens').where({ id: 'refresh-audit' }).first();

    expect(ownerAfter.authSessionVersion).to.equal(target.authSessionVersion);
    expect(identityAfter.passwordHash).to.equal(identityBefore.passwordHash);
    expect(refreshAfter.revokedAt).to.be.null;
  });

  it('refuses password reset for unsealed, inactive, non-owner, and SSO-only accounts', async () => {
    await expectRejected(repository.inspectPasswordResetTarget('owner@example.com'), 'until initial owner bootstrap is sealed');
    await repository.bootstrap(candidate('owner-1', 'owner@example.com'));
    await database('users').where({ id: 'owner-1' }).update({ status: 'pending_deletion' });
    await expectRejected(repository.inspectPasswordResetTarget('owner@example.com'), 'verified local password identity');
    await database('users').where({ id: 'owner-1' }).update({ status: 'active', role: 'admin' });
    await expectRejected(repository.inspectPasswordResetTarget('owner@example.com'), 'verified local password identity');
    await database('users').where({ id: 'owner-1' }).update({ role: 'owner' });
    await database('user_identities').where({ id: 'identity-owner-1' }).update({ passwordHash: null });
    await expectRejected(repository.inspectPasswordResetTarget('owner@example.com'), 'verified local password identity');
  });

  it('enforces singleton constraints and rolls back cleanly', async () => {
    await expectRejected(database('owner_bootstrap').insert({ id: 'secondary' }));
    await expectRejected(database('owner_bootstrap').where({ id: 'primary' }).update({ initialOwnerUserId: 'missing' }));

    await migrateDown(database);

    expect(await database.schema.hasTable('owner_bootstrap')).to.equal(false);
  });
});

describe('owner bootstrap SQLite concurrency', function() {
  this.timeout(10_000);

  const capabilities = allSignInCapabilities();
  let directory: string;
  let firstDatabase: Knex;
  let secondDatabase: Knex;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-owner-bootstrap-'));
    const filename = join(directory, 'bootstrap.sqlite');
    firstDatabase = createSqliteClient(filename);
    secondDatabase = createSqliteClient(filename);

    await migrateUp(firstDatabase);
  });

  afterEach(async () => {
    await firstDatabase?.destroy();
    await secondDatabase?.destroy();

    if (directory)
      await rm(directory, { recursive: true, force: true });
  });

  it('creates one owner for equivalent attempts from separate connections', async () => {
    const outcomes = await Promise.allSettled([
      new OwnerBootstrapRepositoryImpl(firstDatabase, capabilities).bootstrap(candidate('owner-1', 'owner@example.com')),
      new OwnerBootstrapRepositoryImpl(secondDatabase, capabilities).bootstrap(candidate('owner-2', 'OWNER@example.com')),
    ]);

    expect(outcomes.every(outcome => outcome.status === 'fulfilled')).to.equal(true);
    expect(await firstDatabase('users').where({ role: 'owner' })).to.have.length(1);
    expect(await firstDatabase('security_events').where({ eventType: 'owner_bootstrap_completed' })).to.have.length(1);
  });

  it('rejects the losing configuration when separate connections disagree', async () => {
    const outcomes = await Promise.allSettled([
      new OwnerBootstrapRepositoryImpl(firstDatabase, capabilities).bootstrap(candidate('owner-1', 'first@example.com')),
      new OwnerBootstrapRepositoryImpl(secondDatabase, capabilities).bootstrap(candidate('owner-2', 'second@example.com')),
    ]);

    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).to.have.length(1);
    expect(outcomes.filter(outcome => outcome.status === 'rejected')).to.have.length(1);
    expect(await firstDatabase('users').where({ role: 'owner' })).to.have.length(1);
  });
});

function candidate(id: string, email: string, password = 'bootstrap-password'): InitialOwnerCandidate {
  const now = new Date();

  return {
    user: {
      id,
      email: email.toLowerCase(),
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
      providerUserId: email.toLowerCase(),
      providerNamespace: 'global',
      email: email.toLowerCase(),
      passwordHash: bcrypt.hashSync(password, 4),
      verifiedAt: now,
      createdAt: now,
      updatedAt: now,
    },
    password,
  };
}

function baseUser(id: string, email: string | null, role: string, createdAt = new Date()): Record<string, unknown> {
  return {
    id,
    email,
    name: role,
    status: 'active',
    role,
    type: 'user',
    servicePurpose: null,
    createdAt,
    updatedAt: createdAt,
    stateVersion: 0,
  };
}

async function seedOwner(database: Knex, id: string, email: string, createdAt: Date): Promise<void> {
  await database('users').insert(baseUser(id, email, 'owner', createdAt));
  await database('user_identities').insert({
    id: `identity-${id}`,
    userId: id,
    provider: 'email',
    providerNamespace: 'global',
    providerUserId: email,
    email,
    passwordHash: bcrypt.hashSync('bootstrap-password', 4),
    verifiedAt: createdAt,
    createdAt,
    updatedAt: createdAt,
  });
}

async function seedAuthorizationSession(
  database: Knex,
  sessionId: string,
  refreshTokenId: string,
  userId: string,
  now: Date,
): Promise<void> {
  const expiresAt = new Date(now.getTime() + 60_000);

  await database('auth_sessions').insert({
    id: sessionId,
    userId,
    clientId: 'gaia-web',
    scope: 'openid profile offline_access',
    assuranceLevel: 'elevated',
    authenticationMethods: JSON.stringify(['password']),
    authenticatedAt: now,
    authSessionVersion: 0,
    idleExpiresAt: expiresAt,
    absoluteExpiresAt: expiresAt,
    lastRefreshedAt: now,
    lastUsedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  await database('auth_refresh_tokens').insert({
    id: refreshTokenId,
    sessionId,
    selector: `${refreshTokenId}-selector`,
    secretHash: 'a'.repeat(64),
    generation: 0,
    expiresAt,
    createdAt: now,
    updatedAt: now,
  });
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

async function expectRejected(promise: Promise<unknown>, message?: string): Promise<void> {
  let rejection: unknown;

  try {
    await promise;
  } catch (error) {
    rejection = error;
  }

  expect(rejection, 'Expected promise to reject').to.not.be.undefined;

  if (message)
    expect(rejection).to.be.instanceOf(Error).and.have.property('message').that.includes(message);
}

function allSignInCapabilities(): OwnerSignInCapabilities {
  return {
    email: true,
    msentra: true,
    apple: true,
    google: true,
    passkey: { enabled: true, allowedAaguids: null },
  };
}

async function expectUnsealed(database: Knex): Promise<void> {
  expect(await database('users').where({ role: 'owner' })).to.be.empty;
  expect(await database('user_identities')).to.be.empty;

  const bootstrap = await database('owner_bootstrap').where({ id: 'primary' }).first();

  expect(bootstrap.completedAt).to.be.null;
  expect(bootstrap.initialOwnerUserId).to.be.null;
}

function createSqliteClient(filename: string): Knex {
  return createKnex({
    client: 'better-sqlite3',
    connection: { filename },
    useNullAsDefault: true,
    pool: {
      afterCreate(
        connection: { pragma: (statement: string) => void },
        done: (error: Error | null, connection: unknown) => void
      ) {
        connection.pragma('foreign_keys = ON');
        connection.pragma('busy_timeout = 5000');
        done(null, connection);
      },
    },
  });
}
