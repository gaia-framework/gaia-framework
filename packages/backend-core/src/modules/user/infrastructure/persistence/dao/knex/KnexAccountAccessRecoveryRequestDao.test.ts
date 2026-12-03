import { expect } from 'chai';
import knex, { Knex } from 'knex';
import { KnexAccountAccessRecoveryRequestDao } from './KnexAccountAccessRecoveryRequestDao.js';
import { up as createUsers, down as dropUsers } from '../../db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as addUserStateVersion, down as dropUserStateVersion } from '../../db/knex/migrations/users/20260801000200_add_user_state_version.js';
import { up as createUserIdentities, down as dropUserIdentities } from '../../db/knex/migrations/user_identities/20260329000100_create_user_identities_table.js';
import { up as createUserAuthenticators, down as dropUserAuthenticators } from '../../db/knex/migrations/user_authenticators/20260331000100_create_user_authenticators_table.js';
import { up as createRequests, down as dropRequests } from '../../db/knex/migrations/account_access_recovery_requests/20260406000100_create_account_access_recovery_requests_table.js';
import { up as addClaims, down as dropClaims } from '../../db/knex/migrations/account_access_recovery_requests/20260801000100_add_recovery_operation_claims.js';
import { up as createTotpRecoveryCodes, down as dropTotpRecoveryCodes } from '../../../../../auth/infrastructure/persistence/db/knex/migrations/totp/20260402000100_add_totp_support.js';
import { up as createAuthTokens, down as dropAuthTokens } from '../../../../../auth/infrastructure/persistence/db/knex/migrations/auth_tokens/20260110020951_create_auth_tokens_table.js';
import { up as createRefreshTokens, down as dropRefreshTokens } from '../../../../../auth/infrastructure/persistence/db/knex/migrations/refresh_tokens/20250623003825_create_refresh_tokens_table.js';
import { AccountAccessRecoveryRequest } from '../../../../domain/models/AccountAccessRecoveryRequest.js';
import { up as createOwnerBootstrap, down as dropOwnerBootstrap } from '../../db/knex/migrations/owner_bootstrap/20260814000100_create_owner_bootstrap_table.js';
import type { OwnerSignInCapabilities } from '../../../../domain/models/OwnerBootstrap.js';

describe('KnexAccountAccessRecoveryRequestDao', () => {
  const capabilities: OwnerSignInCapabilities = {
    email: true,
    msentra: true,
    apple: true,
    google: true,
    passkey: { enabled: true, allowedAaguids: null },
  };
  let knexClient: Knex;
  let dao: KnexAccountAccessRecoveryRequestDao;

  beforeEach(async () => {
    knexClient = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await createUsers(knexClient);
    await addUserStateVersion(knexClient);
    await createOwnerBootstrap(knexClient);
    await createUserIdentities(knexClient);
    await createUserAuthenticators(knexClient);
    await createTotpRecoveryCodes(knexClient);
    await createAuthTokens(knexClient);
    await createRefreshTokens(knexClient);
    await createRequests(knexClient);
    await addClaims(knexClient);
    await knexClient('users').insert({ id: 'user-1', email: 'user@example.com', name: 'User', status: 'active' });
    dao = new KnexAccountAccessRecoveryRequestDao(knexClient, capabilities);
  });

  afterEach(async () => {
    await dropClaims(knexClient);
    await dropRequests(knexClient);
    await dropRefreshTokens(knexClient);
    await dropAuthTokens(knexClient);
    await dropTotpRecoveryCodes(knexClient);
    await dropUserAuthenticators(knexClient);
    await dropUserIdentities(knexClient);
    await dropOwnerBootstrap(knexClient);
    await dropUserStateVersion(knexClient);
    await dropUsers(knexClient);
    await knexClient.destroy();
  });

  it('commits one transition and its deterministic effects under a concurrent CAS race', async () => {
    const request = await dao.create(createRequest());
    const first = { ...request, approvedAt: new Date('2026-08-01T12:01:00.000Z') };
    const second = { ...request, rejectedAt: new Date('2026-08-01T12:01:00.000Z') };

    const [firstResult, secondResult] = await Promise.all([
      dao.saveIfVersion(first, 0, [{
        id: `${request.id}:1:approved_security`,
        requestId: request.id,
        kind: 'approved_security',
        context: {},
      }]),
      dao.saveIfVersion(second, 0, [{
        id: `${request.id}:1:rejected_security`,
        requestId: request.id,
        kind: 'rejected_security',
        context: {},
      }]),
    ]);

    expect([firstResult, secondResult].filter(Boolean)).to.have.length(1);
    const effects = await knexClient('account_access_recovery_effects').select('kind');
    expect(effects).to.have.length(1);
    expect(['approved_security', 'rejected_security']).to.include(effects[0].kind);
  });

  it('recovers a pre-delivery claim but never replays an expired started delivery', async () => {
    const request = await dao.create(createRequest(), [{
      id: 'effect-1',
      requestId: 'recovery-1',
      kind: 'requested_email',
      context: {},
    }]);
    const now = new Date(Date.now() + 1000);
    const first = await dao.claimNextEffect(now, 'lease-1', new Date(now.getTime() + 1000));
    expect(first?.status).to.equal('claimed');

    const recovered = await dao.claimNextEffect(new Date(now.getTime() + 2000), 'lease-2', new Date(now.getTime() + 3000));
    expect(recovered?.id).to.equal('effect-1');
    expect(recovered?.attempts).to.equal(2);
    expect(await dao.beginEffectDelivery('effect-1', 'lease-2', new Date(now.getTime() + 2100))).to.equal(true);

    const replay = await dao.claimNextEffect(new Date(now.getTime() + 4000), 'lease-3', new Date(now.getTime() + 5000));
    expect(replay).to.be.null;
    const persisted = await knexClient('account_access_recovery_effects').where({ id: 'effect-1' }).first();
    expect(persisted.status).to.equal('outcome_unknown');
    expect(request.id).to.equal('recovery-1');
  });

  it('terminalizes exhausted pre-delivery effects without claiming uncertain delivery', async () => {
    await dao.create(createRequest(), [{
      id: 'effect-failed',
      requestId: 'recovery-1',
      kind: 'requested_email',
      context: {},
    }]);
    const now = new Date(Date.now() + 1_000);
    const claimed = await dao.claimNextEffect(now, 'lease-failed', new Date(now.getTime() + 1_000));

    expect(claimed?.id).to.equal('effect-failed');
    expect(await dao.failEffect('effect-failed', 'lease-failed', 'preparation_failed', now)).to.equal(true);
    const persisted = await knexClient('account_access_recovery_effects').where({ id: 'effect-failed' }).first();
    expect(persisted.status).to.equal('failed');
    expect(await dao.claimNextEffect(new Date(now.getTime() + 2_000), 'lease-next', new Date(now.getTime() + 3_000))).to.be.null;
  });

  it('advances the user version when recovery replaces authentication authority', async () => {
    const request = await dao.create(createRequest());
    const now = new Date('2026-08-01T12:05:00.000Z');
    const claimed = await dao.claimOperation(
      request.id,
      request.stateVersion,
      'operation-1',
      new Date(now.getTime() + 60_000),
      now,
    );
    if (!claimed) throw new Error('Expected recovery operation claim');

    const completed = await dao.completeRecovery({
      requestId: request.id,
      expectedVersion: claimed.stateVersion,
      operationToken: 'operation-1',
      userId: 'user-1',
      normalizedEmail: 'user@example.com',
      passwordHash: 'replacement-password-hash',
      completedAt: now,
      completedByIp: '127.0.0.1',
      completedUserAgent: 'test',
      effects: [],
    });

    expect(completed?.completedAt?.toISOString()).to.equal(now.toISOString());
    const user = await knexClient('users').where({ id: 'user-1' }).first();
    expect(user.stateVersion).to.equal(1);
    expect(user.authSessionVersion).to.equal(1);
  });

  it('rolls back recovery that would revoke the final enabled owner sign-in method', async () => {
    await knexClient('users').where({ id: 'user-1' }).update({ role: 'owner', type: 'user' });
    await knexClient('user_authenticators').insert({
      id: 'passkey-1',
      userId: 'user-1',
      type: 'webauthn',
      credentialId: 'credential-1',
      publicKey: 'public-key',
      signCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const passkeyOnlyDao = new KnexAccountAccessRecoveryRequestDao(knexClient, {
      email: false,
      msentra: false,
      apple: false,
      google: false,
      passkey: { enabled: true, allowedAaguids: null },
    });
    const request = await passkeyOnlyDao.create(createRequest());
    const now = new Date('2026-08-01T12:05:00.000Z');
    const claimed = await passkeyOnlyDao.claimOperation(
      request.id,
      request.stateVersion,
      'operation-1',
      new Date(now.getTime() + 60_000),
      now,
    );
    if (!claimed) throw new Error('Expected recovery operation claim');

    let rejection: unknown;
    try {
      await passkeyOnlyDao.completeRecovery({
        requestId: request.id,
        expectedVersion: claimed.stateVersion,
        operationToken: 'operation-1',
        userId: 'user-1',
        normalizedEmail: 'user@example.com',
        passwordHash: 'replacement-password-hash',
        completedAt: now,
        completedByIp: '127.0.0.1',
        completedUserAgent: 'test',
        effects: [],
      });
    } catch (error) {
      rejection = error;
    }

    expect(rejection).to.be.instanceOf(Error).and.have.property('message').that.includes(
      'At least one active owner',
    );
    expect((await knexClient('user_authenticators').where({ id: 'passkey-1' }).first()).revokedAt)
      .to.be.null;
    expect((await knexClient('account_access_recovery_requests').where({ id: request.id }).first()).completedAt)
      .to.be.null;
  });

  function createRequest(): Omit<AccountAccessRecoveryRequest, 'createdAt' | 'updatedAt'> {
    return {
      id: 'recovery-1',
      userId: 'user-1',
      email: 'user@example.com',
      recoveryType: 'lost_all_factors',
      requiresAdminApproval: true,
      requestedIp: '127.0.0.1',
      requestedUserAgent: 'test',
      availableAt: new Date('2026-08-01T12:00:00.000Z'),
      expiresAt: new Date('2026-08-02T12:00:00.000Z'),
      emailVerifiedAt: new Date('2026-08-01T12:00:00.000Z'),
      approvedAt: null,
      approvedByUserId: null,
      rejectedAt: null,
      rejectedByUserId: null,
      rejectionReason: null,
      canceledAt: null,
      canceledByUserId: null,
      lockedAt: null,
      lockedUntil: null,
      lockReason: null,
      completedAt: null,
      completedByIp: null,
      completedUserAgent: null,
      stateVersion: 0,
      operationToken: null,
      operationExpiresAt: null,
    };
  }
});
