import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import { EmailAddressReservationRepositoryImpl } from "../../repositories/EmailAddressReservationRepositoryImpl.js";
import { KnexAuthorizationSessionRepository } from '../../../../../auth/infrastructure/persistence/repositories/KnexAuthorizationSessionRepository.js';
import { KnexAuthTokenDao } from '../../../../../auth/infrastructure/persistence/dao/knex/KnexAuthTokenDao.js';
import { KnexDatabaseUnitOfWork } from '../../../../../../shared/persistence/knex/KnexDatabaseUnitOfWork.js';
import { KnexUserAuthenticatorDao } from "./KnexUserAuthenticatorDao.js";
import { KnexUserIdentityDao } from "./KnexUserIdentityDao.js";
import { KnexUserPreferencesDao } from "./KnexUserPreferencesDao.js";
import type { OwnerSignInCapabilities } from "../../../../domain/models/OwnerBootstrap.js";
import type { MicrosoftIdentityGateway } from '../../../../../auth/application/ports/MicrosoftIdentityGateway.js';

describe("Knex user first-write DAOs", () => {
  const capabilities: OwnerSignInCapabilities = {
  email: true,
  msentra: true,
  apple: true,
  google: true,
    passkey: { enabled: true, allowedAaguids: null },
  };
  let knex: Knex;

  beforeEach(async () => {
    knex = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await createTables(knex);
  });

  afterEach(async () => {
    await knex.destroy();
  });

  it("returns authoritative preferences when a stale write is suppressed", async () => {
    const dao = new KnexUserPreferencesDao(knex);
    const newer = new Date("2026-08-01T12:01:00.000Z");
    const older = new Date("2026-08-01T12:00:00.000Z");
    await dao.save({ userId: "user-1", preferences: { theme: "new" }, createdAt: newer, updatedAt: newer });

    const authoritative = await dao.save({
      userId: "user-1",
      preferences: { theme: "old" },
      createdAt: older,
      updatedAt: older,
    });

    expect(authoritative.preferences).to.deep.equal({ theme: "new" });
  });

  it("does not replace or delete another registration's email reservation", async () => {
    const repository = new EmailAddressReservationRepositoryImpl(knex);
    const now = new Date();
    await repository.createOrReplace({
      id: 'reservation-1',
      userId: "user-1",
      purpose: 'registration',
      email: "person@example.com",
      previousEmail: null,
      expectedUserStateVersion: 0,
      initiatingSessionId: null,
      tokenHash: "a".repeat(64),
      resendCount: 0,
      resendAvailableAt: now,
      createdAt: now,
      updatedAt: now,
      expiresAt: new Date(now.getTime() + 60_000),
      status: "pending",
    });

    let replacementError: unknown;
    try {
      await repository.createOrReplace({
        id: 'reservation-2',
        userId: "user-2",
        purpose: 'registration',
        email: "person@example.com",
        previousEmail: null,
        expectedUserStateVersion: 0,
        initiatingSessionId: null,
        tokenHash: "b".repeat(64),
        resendCount: 0,
        resendAvailableAt: now,
        createdAt: new Date(now.getTime() + 1_000),
        updatedAt: new Date(now.getTime() + 1_000),
        expiresAt: new Date(now.getTime() + 60_000),
        status: "pending",
      });
    } catch (error) {
      replacementError = error;
    }

    expect(replacementError).to.be.instanceOf(Error);
    expect((await repository.findActiveByEmail("person@example.com"))?.tokenHash).to.equal("a".repeat(64));
  });

  it('does not let a stale delivery failure cancel a replacement reservation', async () => {
    const repository = new EmailAddressReservationRepositoryImpl(knex);
    const now = new Date('2026-08-21T12:00:00.000Z');
    await repository.createOrReplace({
      id: 'reservation-1', userId: 'account-user', purpose: 'account_email_change',
      email: 'new@example.com', previousEmail: 'old@example.com', expectedUserStateVersion: 4,
      initiatingSessionId: 'session-1', tokenHash: 'a'.repeat(64), resendCount: 0,
      resendAvailableAt: now, createdAt: now, updatedAt: now,
      expiresAt: new Date(now.getTime() + 60_000), status: 'pending',
    });
    await repository.replaceToken({
      id: 'reservation-1', userId: 'account-user', expectedTokenHash: 'a'.repeat(64),
      tokenHash: 'b'.repeat(64), resendCount: 1, resendAvailableAt: now,
      expiresAt: new Date(now.getTime() + 120_000), updatedAt: now,
    });

    const cancelled = await repository.cancelIfCurrent({
      id: 'reservation-1', userId: 'account-user', purpose: 'account_email_change',
      expectedTokenHash: 'a'.repeat(64), now: new Date(now.getTime() + 1_000),
    });

    expect(cancelled).to.equal(false);
    expect((await repository.findActiveByUserPurpose(
      'account-user',
      'account_email_change',
      new Date(now.getTime() + 1_000),
    ))?.tokenHash)
      .to.equal('b'.repeat(64));
  });

  it('atomically changes the canonical email and matching email identity once', async () => {
    const repository = new EmailAddressReservationRepositoryImpl(knex);
    const now = new Date('2026-08-21T12:00:00.000Z');
    await knex('users').insert({
      id: 'account-user', role: 'user', email: 'old@example.com', status: 'active',
      stateVersion: 4, name: 'GAIA User', updatedAt: now,
    });
    await knex('user_identities').insert({
      id: 'email-identity', userId: 'account-user', provider: 'email', providerNamespace: 'global',
      providerUserId: 'old@example.com', email: 'old@example.com', passwordHash: 'preserved',
      verifiedAt: now, createdAt: now, updatedAt: now,
    });
    await knex('user_identities').insert({
      id: 'google-target', userId: 'account-user', provider: 'google', providerNamespace: 'global',
      providerUserId: 'google-target-sub', email: 'new@example.com',
      verifiedAt: now, createdAt: now, updatedAt: now,
    });
    await repository.createOrReplace({
      id: 'account-change', userId: 'account-user', purpose: 'account_email_change',
      email: 'new@example.com', previousEmail: 'old@example.com', expectedUserStateVersion: 4,
      initiatingSessionId: 'session-1', tokenHash: 'c'.repeat(64), resendCount: 0,
      resendAvailableAt: now, createdAt: now, updatedAt: now,
      expiresAt: new Date(now.getTime() + 60_000), status: 'pending',
    });

    expect((await knex('users').where({ id: 'account-user' }).first()).email).to.equal('old@example.com');
    const result = await repository.confirm('account_email_change', 'c'.repeat(64), new Date(now.getTime() + 1_000));
    const replay = await repository.confirm('account_email_change', 'c'.repeat(64), new Date(now.getTime() + 2_000));

    expect(result.status).to.equal('confirmed');
    expect(replay.status).to.equal('consumed');
    expect(await knex('users').where({ id: 'account-user' }).first()).to.include({
      email: 'new@example.com', stateVersion: 5,
    });
    expect(await knex('user_identities').where({ id: 'email-identity' }).first()).to.include({
      providerUserId: 'new@example.com', email: 'new@example.com', passwordHash: 'preserved',
    });
    expect(await knex('account_email_change_notifications').where({ reservation_id: 'account-change' })).to.have.length(2);
  });

  it('merges a same-user target email identity while preserving the canonical password identity', async () => {
    const repository = new EmailAddressReservationRepositoryImpl(knex);
    const now = new Date('2026-08-21T12:00:00.000Z');
    await knex('users').insert({
      id: 'account-user', role: 'user', email: 'old@example.com', status: 'active',
      stateVersion: 4, name: 'GAIA User', updatedAt: now,
    });
    await knex('user_identities').insert([
      {
        id: 'canonical-email', userId: 'account-user', provider: 'email', providerNamespace: 'global',
        providerUserId: 'old@example.com', email: 'old@example.com', passwordHash: 'preserved',
        verifiedAt: now, createdAt: now, updatedAt: now,
      },
      {
        id: 'redundant-target-email', userId: 'account-user', provider: 'email', providerNamespace: 'global',
        providerUserId: 'new@example.com', email: 'new@example.com', passwordHash: 'superseded',
        verifiedAt: now, createdAt: now, updatedAt: now,
      },
    ]);
    await repository.createOrReplace({
      id: 'same-user-change', userId: 'account-user', purpose: 'account_email_change',
      email: 'new@example.com', previousEmail: 'old@example.com', expectedUserStateVersion: 4,
      initiatingSessionId: null, tokenHash: '1'.repeat(64), resendCount: 0,
      resendAvailableAt: now, createdAt: now, updatedAt: now,
      expiresAt: new Date(now.getTime() + 60_000), status: 'pending',
    });

    const result = await repository.confirm(
      'account_email_change',
      '1'.repeat(64),
      new Date(now.getTime() + 1_000),
    );

    expect(result.status).to.equal('confirmed');
    const emailIdentities = await knex('user_identities').where({ userId: 'account-user', provider: 'email' });
    expect(emailIdentities).to.have.length(1);
    expect(emailIdentities[0]).to.include({
      id: 'canonical-email', providerUserId: 'new@example.com', email: 'new@example.com', passwordHash: 'preserved',
    });
  });

  it('rejects a target used by another verified first-party identity', async () => {
    const repository = new EmailAddressReservationRepositoryImpl(knex);
    const now = new Date('2026-08-21T12:00:00.000Z');
    await knex('users').insert([
      { id: 'source-user', role: 'user', email: 'old@example.com', status: 'active', stateVersion: 0, updatedAt: now },
      { id: 'other-user', role: 'user', email: 'other@example.com', status: 'active', stateVersion: 0, updatedAt: now },
    ]);
    await knex('user_identities').insert({
      id: 'google-identity', userId: 'other-user', provider: 'google', providerNamespace: 'global', providerUserId: 'google-sub',
      email: 'new@example.com', verifiedAt: now, createdAt: now, updatedAt: now,
    });
    await repository.createOrReplace({
      id: 'conflicting-change', userId: 'source-user', purpose: 'account_email_change',
      email: 'new@example.com', previousEmail: 'old@example.com', expectedUserStateVersion: 0,
      initiatingSessionId: 'session-1', tokenHash: 'd'.repeat(64), resendCount: 0,
      resendAvailableAt: now, createdAt: now, updatedAt: now,
      expiresAt: new Date(now.getTime() + 60_000), status: 'pending',
    });

    const result = await repository.confirm('account_email_change', 'd'.repeat(64), new Date(now.getTime() + 1_000));

    expect(result.status).to.equal('email_unavailable');
    expect((await knex('users').where({ id: 'source-user' }).first()).email).to.equal('old@example.com');
  });

  it('rejects confirmation when the target identity was unlinked after the request', async () => {
    const repository = new EmailAddressReservationRepositoryImpl(knex);
    const now = new Date('2026-08-21T12:00:00.000Z');
    await knex('users').insert({
      id: 'source-user', role: 'user', email: 'old@example.com', status: 'active', stateVersion: 0, updatedAt: now,
    });
    await knex('user_identities').insert({
      id: 'linked-target', userId: 'source-user', provider: 'google', providerNamespace: 'global', providerUserId: 'google-sub',
      email: 'new@example.com', verifiedAt: now, createdAt: now, updatedAt: now,
    });
    await repository.createOrReplace({
      id: 'unlinked-change', userId: 'source-user', purpose: 'account_email_change',
      email: 'new@example.com', previousEmail: 'old@example.com', expectedUserStateVersion: 0,
      initiatingSessionId: 'session-1', tokenHash: '9'.repeat(64), resendCount: 0,
      resendAvailableAt: now, createdAt: now, updatedAt: now,
      expiresAt: new Date(now.getTime() + 60_000), status: 'pending',
    });
    await knex('user_identities').where({ id: 'linked-target' }).del();

    const result = await repository.confirm('account_email_change', '9'.repeat(64), new Date(now.getTime() + 1_000));

    expect(result.status).to.equal('email_not_linked');
    expect((await knex('users').where({ id: 'source-user' }).first()).email).to.equal('old@example.com');
  });

  it('commits the email swap and other-session revocation in one transaction', async () => {
    const reservations = new EmailAddressReservationRepositoryImpl(knex);
    const sessions = new KnexAuthorizationSessionRepository(knex, microsoftGateway());
    const transactions = new KnexDatabaseUnitOfWork(knex);
    const now = new Date('2026-08-21T12:00:00.000Z');
    await seedAccountEmailChange(knex, now, 'atomic-change', 'e'.repeat(64));

    const result = await transactions.execute(async transaction => {
      const confirmation = await reservations.confirm(
        'account_email_change',
        'e'.repeat(64),
        new Date(now.getTime() + 1_000),
        transaction,
      );
      expect(confirmation.status).to.equal('confirmed');
      const revocation = await sessions.retainOnlySessionInTransaction(
        'account-user',
        'session-1',
        'account_email_changed',
        new Date(now.getTime() + 1_000),
        transaction,
      );
      return revocation;
    });

    expect(result).to.deep.equal({ retained: true, revokedSessionIds: ['session-2'] });
    expect((await knex('users').where({ id: 'account-user' }).first()).email).to.equal('new@example.com');
    expect((await knex('auth_sessions').where({ id: 'session-1' }).first()).revokedAt).to.be.null;
    expect((await knex('auth_sessions').where({ id: 'session-2' }).first()).revokedAt).to.not.be.null;
    expect((await knex('auth_refresh_tokens').where({ sessionId: 'session-2' }).first()).revokedAt).to.not.be.null;
  });

  it('rolls back the email swap and session revocation when the unit of work fails', async () => {
    const reservations = new EmailAddressReservationRepositoryImpl(knex);
    const sessions = new KnexAuthorizationSessionRepository(knex, microsoftGateway());
    const transactions = new KnexDatabaseUnitOfWork(knex);
    const now = new Date('2026-08-21T12:00:00.000Z');
    await seedAccountEmailChange(knex, now, 'rollback-change', 'f'.repeat(64));

    let failure: unknown;
    try {
      await transactions.execute(async transaction => {
        await reservations.confirm(
          'account_email_change',
          'f'.repeat(64),
          new Date(now.getTime() + 1_000),
          transaction,
        );
        await sessions.retainOnlySessionInTransaction(
          'account-user',
          'session-1',
          'account_email_changed',
          new Date(now.getTime() + 1_000),
          transaction,
        );
        throw new Error('rollback');
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(Error);
    expect((await knex('users').where({ id: 'account-user' }).first()).email).to.equal('old@example.com');
    expect((await knex('email_address_reservations').where({ id: 'rollback-change' }).first()).status).to.equal('pending');
    expect(await knex('account_email_change_notifications').where({ reservation_id: 'rollback-change' })).to.have.length(0);
    expect((await knex('auth_sessions').where({ id: 'session-2' }).first()).revokedAt).to.be.null;
    expect((await knex('auth_refresh_tokens').where({ sessionId: 'session-2' }).first()).revokedAt).to.be.null;
  });

  it('rolls back an identity-link token claim when attaching the identity fails', async () => {
    const tokens = new KnexAuthTokenDao(knex);
    const identities = new KnexUserIdentityDao(knex, capabilities);
    const transactions = new KnexDatabaseUnitOfWork(knex);
    const now = new Date();
    await knex('users').insert({
      id: 'link-user', role: 'user', email: 'link@example.com', status: 'active', stateVersion: 0, updatedAt: now,
    });
    await knex('auth_tokens').insert({
      id: 'link-token', usedAt: null, revokedAt: null,
      expiresAt: new Date(now.getTime() + 60_000), consumedIp: null, consumedUserAgent: null,
    });

    let failure: unknown;
    try {
      await transactions.execute(async transaction => {
        expect(await tokens.markUsed('link-token', undefined, undefined, transaction)).to.equal(true);
        await identities.save({
          id: 'google-link', userId: 'link-user', provider: 'google', providerUserId: 'google-sub',
          providerNamespace: 'global',
          email: 'link@example.com', verifiedAt: now, createdAt: now, updatedAt: now,
        }, transaction);
        throw new Error('rollback');
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(Error);
    expect((await knex('auth_tokens').where({ id: 'link-token' }).first()).usedAt).to.be.null;
    expect(await knex('user_identities').where({ id: 'google-link' }).first()).to.be.undefined;
  });

  it("never transfers an existing identity to another user", async () => {
    const dao = new KnexUserIdentityDao(knex, capabilities);
    const now = new Date();
    await dao.save({
      id: "identity-1",
      userId: "user-1",
      provider: "email",
      providerNamespace: 'global',
      providerUserId: "person@example.com",
      createdAt: now,
      updatedAt: now,
    });

    let ownershipError: unknown;
    try {
      await dao.save({
        id: "identity-1",
        userId: "user-2",
        provider: "email",
        providerNamespace: 'global',
        providerUserId: "person@example.com",
        createdAt: now,
        updatedAt: new Date(now.getTime() + 1_000),
      });
    } catch (error) {
      ownershipError = error;
    }

    expect(ownershipError).to.be.instanceOf(Error);
    expect((await dao.findById("identity-1"))?.userId).to.equal("user-1");
  });

  it('isolates equal Microsoft object IDs in different organizational tenant namespaces', async () => {
    const dao = new KnexUserIdentityDao(knex, capabilities);
    const now = new Date();
    await dao.save({
      id: 'tenant-a-identity', userId: 'user-1', provider: 'msentra',
      providerNamespace: 'entra-org:00000000-0000-4000-8000-000000000001',
      providerUserId: 'shared-oid', createdAt: now, updatedAt: now,
    });
    await dao.save({
      id: 'tenant-b-identity', userId: 'user-2', provider: 'msentra',
      providerNamespace: 'entra-org:00000000-0000-4000-8000-000000000002',
      providerUserId: 'shared-oid', createdAt: now, updatedAt: now,
    });

    expect((await dao.findByLocator({
      provider: 'msentra',
      providerNamespace: 'entra-org:00000000-0000-4000-8000-000000000001',
      providerUserId: 'shared-oid',
    }))?.userId).to.equal('user-1');
    expect((await dao.findByLocator({
      provider: 'msentra',
      providerNamespace: 'entra-org:00000000-0000-4000-8000-000000000002',
      providerUserId: 'shared-oid',
    }))?.userId).to.equal('user-2');
  });

  it("transfers an identity only from its expected owner", async () => {
    const dao = new KnexUserIdentityDao(knex, capabilities);
    const now = new Date();
    const identity = {
      id: "identity-transfer",
      userId: "placeholder-user",
      provider: "discord" as const,
      providerNamespace: 'global' as const,
      providerUserId: "discord-1",
      createdAt: now,
      updatedAt: now,
    };
    await dao.save(identity);

    const transferred = await dao.transferOwnership({
      ...identity,
      userId: "target-user",
      updatedAt: new Date(now.getTime() + 1_000),
    }, "placeholder-user");
    const staleTransfer = await dao.transferOwnership({
      ...identity,
      userId: "other-user",
      updatedAt: new Date(now.getTime() + 2_000),
    }, "placeholder-user");

    expect(transferred?.userId).to.equal("target-user");
    expect(staleTransfer).to.be.null;
    expect((await dao.findById(identity.id))?.userId).to.equal("target-user");
  });

  it("persists a TOTP authenticator without a passkey counter", async () => {
    const dao = new KnexUserAuthenticatorDao(knex, capabilities);
    const createdAt = new Date("2026-10-25T12:00:00.000Z");

    await dao.save({
      id: "totp-authenticator",
      userId: "user-1",
      type: "totp",
      provider: "totp",
      secretEncrypted: "synthetic-encrypted-secret",
      verifiedAt: createdAt,
      createdAt,
      updatedAt: createdAt,
    });

    const persisted = await dao.findById("totp-authenticator");
    expect(persisted?.type).to.equal("totp");
    expect(persisted?.signCount).to.equal(0);
    expect(persisted?.secretEncrypted).to.equal("synthetic-encrypted-secret");
  });

  it("records passkey use monotonically and cannot revive a revoked authenticator", async () => {
    const dao = new KnexUserAuthenticatorDao(knex, capabilities);
    const createdAt = new Date("2026-08-01T12:00:00.000Z");
    await dao.save({
      id: "authenticator-1",
      userId: "user-1",
      type: "webauthn",
      credentialId: "credential-1",
      signCount: 0,
      createdAt,
      updatedAt: createdAt,
    });
    await Promise.all([
      dao.recordPasskeyUse("authenticator-1", { signCount: 10, usedAt: new Date(createdAt.getTime() + 10_000) }),
      dao.recordPasskeyUse("authenticator-1", { signCount: 5, usedAt: new Date(createdAt.getTime() + 5_000) }),
    ]);
    expect((await dao.findById("authenticator-1"))?.signCount).to.equal(10);

    await dao.revoke("authenticator-1", new Date(createdAt.getTime() + 20_000));
    expect(await dao.recordPasskeyUse("authenticator-1", {
      signCount: 20,
      usedAt: new Date(createdAt.getTime() + 30_000),
    })).to.equal(false);
    expect((await dao.findById("authenticator-1"))?.revokedAt).to.not.be.null;
  });

  it("does not let a stale nickname save regress a concurrent passkey counter", async () => {
    const dao = new KnexUserAuthenticatorDao(knex, capabilities);
    const createdAt = new Date("2026-08-01T12:00:00.000Z");
    const authenticator = {
      id: "authenticator-nickname-race",
      userId: "user-1",
      type: "webauthn" as const,
      credentialId: "credential-nickname-race",
      signCount: 10,
      createdAt,
      updatedAt: createdAt,
    };
    await dao.save(authenticator);
    const stale = await dao.findById(authenticator.id);
    expect(stale).to.not.be.null;

    await dao.recordPasskeyUse(authenticator.id, {
      signCount: 20,
      usedAt: new Date("2026-08-01T12:01:00.000Z"),
    });
    await dao.save({
      ...stale!,
      nickname: "Work laptop",
      updatedAt: new Date("2026-08-01T12:02:00.000Z"),
    });

    const persisted = await dao.findById(authenticator.id);
    expect(persisted?.nickname).to.equal("Work laptop");
    expect(persisted?.signCount).to.equal(20);
  });
});

async function createTables(knex: Knex): Promise<void> {
  await knex.schema.createTable("users", table => {
    table.string("id").primary();
    table.string("role").notNullable();
    table.string("email").nullable().unique();
    table.string("name").nullable();
    table.string("status").nullable();
    table.integer("stateVersion").notNullable().defaultTo(0);
    table.timestamp("updatedAt").nullable();
  });
  await knex.schema.createTable("owner_bootstrap", table => {
    table.string("id").primary();
    table.timestamp("updatedAt").notNullable();
  });
  await knex("owner_bootstrap").insert({ id: "primary", updatedAt: new Date() });
  await knex.schema.createTable("user_preferences", table => {
    table.string("userId").primary();
    table.text("preferences").notNullable();
    table.uuid("customInstructionsId").nullable();
    table.timestamp("createdAt").notNullable();
    table.timestamp("updatedAt").notNullable();
  });
  await knex.schema.createTable("email_address_reservations", table => {
    table.string("id").primary();
    table.string("user_id").notNullable();
    table.string("purpose").notNullable();
    table.string("email").notNullable();
    table.string("previous_email").nullable();
    table.integer("expected_user_state_version").notNullable();
    table.string("initiating_session_id").nullable();
    table.string("token_hash").notNullable().unique();
    table.integer("resend_count").notNullable();
    table.timestamp("resend_available_at").notNullable();
    table.timestamp("created_at").notNullable();
    table.timestamp("updated_at").notNullable();
    table.timestamp("expires_at").notNullable();
    table.string("status").notNullable();
    table.timestamp("consumed_at").nullable();
    table.timestamp("cancelled_at").nullable();
    table.unique(["email", "status"]);
  });
  await knex.schema.createTable("user_identities", table => {
    table.string("id").primary();
    table.string("userId").notNullable();
    table.string("provider").notNullable();
    table.string("providerNamespace").notNullable().defaultTo('global');
    table.string("providerUserId").notNullable();
    table.string("providerUsername").nullable();
    table.string("providerDisplayName").nullable();
    table.string("email").nullable();
    table.string("passwordHash").nullable();
    table.timestamp("verifiedAt").nullable();
    table.timestamp("createdAt").notNullable();
    table.timestamp("updatedAt").notNullable();
    table.unique(["provider", "providerNamespace", "providerUserId"]);
  });
  await knex.schema.createTable('auth_tokens', table => {
    table.string('id').primary();
    table.timestamp('usedAt').nullable();
    table.timestamp('revokedAt').nullable();
    table.timestamp('expiresAt').notNullable();
    table.string('consumedIp').nullable();
    table.string('consumedUserAgent').nullable();
  });
  await knex.schema.createTable('account_email_change_notifications', table => {
    table.string('id').primary();
    table.string('reservation_id').notNullable();
    table.string('user_id').notNullable();
    table.string('recipient_kind').notNullable();
    table.string('email').notNullable();
    table.string('user_name').nullable();
    table.string('status').notNullable();
    table.integer('attempt_count').notNullable();
    table.timestamp('next_attempt_at').notNullable();
    table.string('lease_id').nullable();
    table.timestamp('lease_expires_at').nullable();
    table.string('last_failure_code').nullable();
    table.timestamp('sent_at').nullable();
    table.timestamp('created_at').notNullable();
    table.timestamp('updated_at').notNullable();
  });
  await knex.schema.createTable("user_authenticators", table => {
    table.string("id").primary();
    table.string("userId").notNullable();
    table.string("type").notNullable();
    table.string("provider").nullable();
    table.string("credentialId").nullable().unique();
    table.text("publicKey").nullable();
    table.integer("signCount").notNullable().defaultTo(0);
    table.text("transports").nullable();
    table.string("aaguid").nullable();
    table.string("nickname").nullable();
    table.boolean("backedUp").nullable();
    table.string("deviceType").nullable();
    table.timestamp("verifiedAt").nullable();
    table.text("secretEncrypted").nullable();
    table.string("totpAlgorithm").nullable();
    table.integer("totpDigits").nullable();
    table.integer("totpPeriodSeconds").nullable();
    table.timestamp("createdAt").notNullable();
    table.timestamp("updatedAt").notNullable();
    table.timestamp("lastUsedAt").nullable();
    table.timestamp("revokedAt").nullable();
  });
  await knex.schema.createTable('auth_sessions', table => {
    table.string('id').primary();
    table.string('userId').notNullable();
    table.timestamp('idleExpiresAt').notNullable();
    table.timestamp('absoluteExpiresAt').notNullable();
    table.timestamp('revokedAt').nullable();
    table.string('revocationReason').nullable();
    table.timestamp('updatedAt').notNullable();
  });
  await knex.schema.createTable('auth_refresh_tokens', table => {
    table.string('id').primary();
    table.string('sessionId').notNullable();
    table.timestamp('revokedAt').nullable();
    table.timestamp('updatedAt').notNullable();
  });
}

async function seedAccountEmailChange(knex: Knex, now: Date, reservationId: string, tokenHash: string): Promise<void> {
  await knex('users').insert({
    id: 'account-user', role: 'user', email: 'old@example.com', status: 'active',
    stateVersion: 4, name: 'GAIA User', updatedAt: now,
  });
  await knex('user_identities').insert({
    id: 'email-identity', userId: 'account-user', provider: 'email', providerNamespace: 'global',
    providerUserId: 'old@example.com', email: 'old@example.com', passwordHash: 'preserved',
    verifiedAt: now, createdAt: now, updatedAt: now,
  });
  await knex('user_identities').insert({
    id: `${reservationId}-target`, userId: 'account-user', provider: 'google', providerNamespace: 'global',
    providerUserId: `${reservationId}-google-sub`, email: 'new@example.com',
    verifiedAt: now, createdAt: now, updatedAt: now,
  });
  await knex('email_address_reservations').insert({
    id: reservationId, user_id: 'account-user', purpose: 'account_email_change',
    email: 'new@example.com', previous_email: 'old@example.com', expected_user_state_version: 4,
    initiating_session_id: 'session-1', token_hash: tokenHash, resend_count: 0,
    resend_available_at: now, created_at: now, updated_at: now,
    expires_at: new Date(now.getTime() + 60_000), status: 'pending',
  });
  const expiresAt = new Date(now.getTime() + 60_000);
  await knex('auth_sessions').insert([
    { id: 'session-1', userId: 'account-user', idleExpiresAt: expiresAt, absoluteExpiresAt: expiresAt, updatedAt: now },
    { id: 'session-2', userId: 'account-user', idleExpiresAt: expiresAt, absoluteExpiresAt: expiresAt, updatedAt: now },
  ]);
  await knex('auth_refresh_tokens').insert([
    { id: 'refresh-1', sessionId: 'session-1', updatedAt: now },
    { id: 'refresh-2', sessionId: 'session-2', updatedAt: now },
  ]);
}

function microsoftGateway(): MicrosoftIdentityGateway {
  return {
    policy: {
      enabled: true, appClientId: 'client', appRegistrationTenantId: '00000000-0000-4000-8000-000000000001',
      organizationTenantPolicy: { mode: 'single', allowedTenantIds: [] }, enablePersonalAccounts: false,
      requiredDelegatedScopes: ['api.access'], authority: 'https://login.microsoftonline.com/00000000-0000-4000-8000-000000000001',
    },
    async verifyHumanCredential() { return { ok: false, status: 401, code: 'msentra_invalid_credential' }; },
    isSessionAllowed() { return true; },
  };
}
