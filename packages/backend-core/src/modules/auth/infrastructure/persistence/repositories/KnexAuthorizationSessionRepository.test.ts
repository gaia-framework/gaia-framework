import { ConfigReader, ConfigService } from "@gaia-framework/config";
import { randomUUID } from "node:crypto";
import { AuthorizationSessionServiceImpl } from "../../../application/services/sessions/AuthorizationSessionServiceImpl.js";
import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import createKnex, { type Knex } from "knex";
import type { AuthorizationSession } from "../../../domain/models/AuthorizationSession.js";
import { up as createAuthorizationSessions } from "../db/knex/migrations/refresh_tokens/20250623003825_create_refresh_tokens_table.js";
import { KnexAuthorizationSessionRepository } from "./KnexAuthorizationSessionRepository.js";
import type { MicrosoftIdentityGateway } from '../../../application/ports/MicrosoftIdentityGateway.js';

use(chaiAsPromised);

describe("KnexAuthorizationSessionRepository", () => {
  let knex: Knex;
  let repository: KnexAuthorizationSessionRepository;

  beforeEach(async () => {
    knex = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await knex.schema.createTable("users", table => {
      table.uuid("id").primary();
      table.string("status").notNullable();
      table.integer("authSessionVersion").notNullable().defaultTo(0);
      table.timestamp("updatedAt").notNullable();
    });
    await createAuthorizationSessions(knex);
    await knex("users").insert({ id: "00000000-0000-4000-8000-000000000001", status: "active", authSessionVersion: 0, updatedAt: new Date() });
    repository = new KnexAuthorizationSessionRepository(knex, microsoftGateway());
  });

  afterEach(async () => {
    await knex.destroy();
  });

  it("looks up one current session and preserves per-account refresh and revocation with 172 sign-ins", async () => {
    const now = new Date();
    const owner = createSession(now).userId;
    const neighbor = randomUUID();
    await knex("users").insert({ id: neighbor, status: "active", authSessionVersion: 0, updatedAt: now });
    type Dependencies = ConstructorParameters<typeof AuthorizationSessionServiceImpl>;
    const service = new AuthorizationSessionServiceImpl(
      repository,
      {
        generateBearerToken: () => ({ token: "test-access", type: "bearer", issuedAt: now, expiresAt: new Date(now.getTime() + 900_000) }),
        validateBearerToken: () => ({ isValid: false }),
        getJwks: () => ({ keys: [] }),
      },
      { findByUserId: async (id: string) => ({ id, status: "active", type: "user" }) } as Dependencies[2],
      new ConfigService(new ConfigReader({ auth: { refreshTokens: { hmacKey: "test-only-key" } } })),
      { record: async event => ({ ...event, id: randomUUID(), createdAt: now }), countRecent: async () => 0 },
      { markRevoked: async () => {}, isActive: async (id, user, version) => !!await repository.findActive(id, user, version, new Date()) },
    );
    const signIn = (userId: string, clientId: string) => service.create({
      userId, clientId, scopes: ["openid", "offline_access"], assuranceLevel: "baseline",
      authenticationMethods: ["pwd"], authenticatedAt: now,
    });
    const current = await signIn(owner, "gaia-web");
    const phone = await signIn(owner, "gaia-ios");
    const probe = await signIn(owner, "gaia-web");
    const laptop = await signIn(owner, "gaia-web");
    for (let index = 4; index < 172; index++) await signIn(owner, "gaia-web");
    const unrelated = await signIn(neighbor, "gaia-web");
    expect(await service.list(owner, current.session.id)).to.have.length(172);

    const queries: string[] = [];
    const observe = (query: { sql: string }) => queries.push(query.sql);
    knex.on("query", observe);
    try {
      expect(await service.getCurrent(owner, current.session.id, 0)).to.deep.equal(current.session);
    } finally {
      knex.off("query", observe);
    }
    expect(queries).to.have.length(1);
    expect(queries[0]).to.match(/where .*\bid\b.*limit/i);
    expect(await service.getCurrent(neighbor, current.session.id, 0)).to.be.null;
    expect(await service.getCurrent(owner, current.session.id, 1)).to.be.null;

    expect(await service.revoke(neighbor, phone.session.id, "user_revoked")).to.equal(false);
    const rotated = await service.rotate(current.refresh_token, "gaia-web");
    expect(rotated.session.id).to.equal(current.session.id);
    await service.revokeByRefreshToken(probe.refresh_token, "logout");
    expect(await service.getCurrent(owner, probe.session.id, 0)).to.be.null;
    expect(await service.revoke(owner, phone.session.id, "user_revoked")).to.equal(true);
    await expect(service.rotate(phone.refresh_token, "gaia-ios")).to.be.rejectedWith("no longer active");
    expect(await service.revokeOthers(owner, current.session.id, "user_revoked")).to.equal(169);
    await expect(service.rotate(laptop.refresh_token, "gaia-web")).to.be.rejectedWith("no longer active");
    expect((await service.list(owner, current.session.id)).map(item => item.id)).to.deep.equal([current.session.id]);
    expect((await service.rotate(rotated.refresh_token, "gaia-web")).session.id).to.equal(current.session.id);
    expect((await service.rotate(unrelated.refresh_token, "gaia-web")).session.id).to.equal(unrelated.session.id);

    for (const expiry of ["idleExpiresAt", "absoluteExpiresAt"]) {
      const expired = await signIn(owner, "gaia-web");
      await knex("auth_sessions").where({ id: expired.session.id }).update({ [expiry]: now });
      expect(await service.getCurrent(owner, expired.session.id, 0)).to.be.null;
      expect(await service.getDeviceOrigin(owner, expired.session.id, 0)).not.to.be.null;
      expect(await service.getDeviceOrigin(neighbor, expired.session.id, 0)).to.be.null;
      expect(await service.getDeviceOrigin(owner, expired.session.id, 1)).to.be.null;
    }
    const replaced = await signIn(owner, "gaia-web");
    await service.revokeByRefreshToken(replaced.refresh_token, "browser_session_replaced");
    expect(await service.getCurrent(owner, replaced.session.id, 0)).to.be.null;
    expect(await service.getDeviceOrigin(owner, replaced.session.id, 0)).not.to.be.null;
    await repository.revokeOtherSessions(owner, current.session.id, "sign_out_others", new Date());
    expect(await service.getDeviceOrigin(owner, replaced.session.id, 0)).to.be.null;
  });

  it("rotates once and revokes the session family when the consumed token is replayed", async () => {
    const now = new Date();
    const session = createSession(now);
    await repository.create(session, {
      id: "00000000-0000-4000-8000-000000000010",
      sessionId: session.id,
      selector: "selector-one",
      secretHash: "11".repeat(32),
      generation: 0,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
      updatedAt: now,
    });

    const first = await repository.rotate({
      selector: "selector-one",
      secretHash: "11".repeat(32),
      expectedClientId: "gaia-ios",
      replacement: replacement(session.id, 1, "selector-two", now),
      idleLifetimeMs: 60_000,
      now,
    });
    expect(first.status).to.equal("rotated");

    const replay = await repository.rotate({
      selector: "selector-one",
      secretHash: "11".repeat(32),
      expectedClientId: "gaia-ios",
      replacement: replacement(session.id, 2, "selector-three", now),
      idleLifetimeMs: 60_000,
      now: new Date(now.getTime() + 1),
    });
    expect(replay.status).to.equal("replayed");
    expect(await repository.findActive(session.id, session.userId, 0, new Date())).to.be.null;
    expect(await knex("auth_refresh_tokens").where({ sessionId: session.id }).whereNull("revokedAt")).to.have.length(0);
  });

  it("does not consume a token for a different client", async () => {
    const now = new Date();
    const session = createSession(now);
    await repository.create(session, {
      id: "00000000-0000-4000-8000-000000000010",
      sessionId: session.id,
      selector: "selector-one",
      secretHash: "11".repeat(32),
      generation: 0,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
      updatedAt: now,
    });

    const result = await repository.rotate({
      selector: "selector-one",
      secretHash: "11".repeat(32),
      expectedClientId: "gaia-cli",
      replacement: replacement(session.id, 1, "selector-two", now),
      idleLifetimeMs: 60_000,
      now,
    });

    expect(result.status).to.equal("invalid");
    expect(await knex("auth_refresh_tokens").where({ selector: "selector-one" }).first("consumedAt")).to.include({ consumedAt: null });
  });

  it("rejects incomplete Microsoft provenance before persistence", async () => {
    const now = new Date();
    const session = createSession(now);
    session.authenticationProvider = 'msentra';
    session.authenticationAccountType = 'organization';

    await expect(repository.create(session, {
      id: "00000000-0000-4000-8000-000000000010",
      sessionId: session.id,
      selector: "selector-one",
      secretHash: "11".repeat(32),
      generation: 0,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
      updatedAt: now,
    })).to.be.rejectedWith('Authorization session authentication provenance is invalid.');

    expect(await knex('auth_sessions')).to.have.length(0);
  });
});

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

function createSession(now: Date): AuthorizationSession {
  return {
    id: "00000000-0000-4000-8000-000000000002",
    userId: "00000000-0000-4000-8000-000000000001",
    clientId: "gaia-ios",
    scopes: ["offline_access", "openid", "profile"],
    assuranceLevel: "baseline",
    authenticationMethods: ["pwd"],
    authenticatedAt: now,
    authSessionVersion: 0,
    idleExpiresAt: new Date(now.getTime() + 60_000),
    absoluteExpiresAt: new Date(now.getTime() + 120_000),
    lastRefreshedAt: now,
    lastUsedAt: now,
    createdAt: now,
    updatedAt: now,
  };
}

function replacement(sessionId: string, generation: number, selector: string, now: Date) {
  return {
    id: `00000000-0000-4000-8000-00000000001${generation}`,
    sessionId,
    selector,
    secretHash: "22".repeat(32),
    generation,
    expiresAt: new Date(now.getTime() + 60_000),
    createdAt: now,
    updatedAt: now,
  };
}
