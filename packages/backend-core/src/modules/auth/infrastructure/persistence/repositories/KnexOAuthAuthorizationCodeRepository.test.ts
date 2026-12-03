import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import type { OAuthAuthorizationCodeRecord } from "../../../domain/ports/repositories/OAuthAuthorizationCodeRepository.js";
import { up as createAuthorizationSessions } from "../db/knex/migrations/refresh_tokens/20250623003825_create_refresh_tokens_table.js";
import { KnexOAuthAuthorizationCodeRepository } from "./KnexOAuthAuthorizationCodeRepository.js";

describe("KnexOAuthAuthorizationCodeRepository", () => {
  let knex: Knex;

  beforeEach(async () => {
    knex = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await knex.schema.createTable("users", table => {
      table.uuid("id").primary();
      table.string("status").notNullable();
      table.integer("authSessionVersion").notNullable().defaultTo(0);
    });
    await createAuthorizationSessions(knex);
    await knex("users").insert({ id: "00000000-0000-4000-8000-000000000001", status: "active", authSessionVersion: 0 });
    const now = new Date();
    await knex("auth_sessions").insert({
      id: "00000000-0000-4000-8000-000000000002",
      userId: "00000000-0000-4000-8000-000000000001",
      clientId: "gaia-ios",
      scope: "openid offline_access",
      assuranceLevel: "baseline",
      authenticationMethods: JSON.stringify(["pwd"]),
      authenticatedAt: now,
      authSessionVersion: 0,
      idleExpiresAt: new Date(now.getTime() + 60_000),
      absoluteExpiresAt: new Date(now.getTime() + 120_000),
      lastRefreshedAt: now,
      lastUsedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  });

  afterEach(async () => {
    await knex.destroy();
  });

  it("consumes an unexpired authorization code only once", async () => {
    const repository = new KnexOAuthAuthorizationCodeRepository(knex);
    const now = new Date();
    await repository.create({
      id: "00000000-0000-4000-8000-000000000003",
      userId: "00000000-0000-4000-8000-000000000001",
      sourceSessionId: "00000000-0000-4000-8000-000000000002",
      codeHash: "33".repeat(32),
      clientId: "gaia-ios",
      redirectUri: "https://app.example.test/oauth/native/ios/callback",
      codeChallenge: "challenge",
      codeChallengeMethod: "S256",
      scopes: ["openid", "offline_access"],
      assuranceLevel: "baseline",
      authenticationMethods: ["pwd"],
      authenticatedAt: now,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
    });

    expect(await repository.consume("00000000-0000-4000-8000-000000000003", now)).to.equal(true);
    expect(await repository.consume("00000000-0000-4000-8000-000000000003", now)).to.equal(false);
  });

  it("rejects incomplete or cross-provider Microsoft provenance before persistence", async () => {
    const repository = new KnexOAuthAuthorizationCodeRepository(knex);

    await expect(repository.create(createRecord({
      authenticationProvider: "msentra",
      authenticationAccountType: "organization",
    }))).to.be.rejectedWith("OAuth authorization code authentication provenance is invalid.");
    await expect(repository.create(createRecord({
      authenticationProvider: "google",
      authenticationAccountType: "organization",
      authenticationTenantId: "42f518af-7585-4cfb-9b1c-bb9a60cef917",
    }))).to.be.rejectedWith("OAuth authorization code authentication provenance is invalid.");

    expect(await knex("oauth_authorization_codes").count<{ count: number }>("id as count").first())
      .to.deep.equal({ count: 0 });
  });

  it("persists tenant-qualified Microsoft provenance", async () => {
    const repository = new KnexOAuthAuthorizationCodeRepository(knex);
    await repository.create(createRecord({
      authenticationProvider: "msentra",
      authenticationAccountType: "organization",
      authenticationTenantId: "42f518af-7585-4cfb-9b1c-bb9a60cef917",
    }));

    expect(await repository.findByHash("77".repeat(32))).to.include({
      authenticationProvider: "msentra",
      authenticationAccountType: "organization",
      authenticationTenantId: "42f518af-7585-4cfb-9b1c-bb9a60cef917",
    });
  });

  it("does not consume an expired authorization code", async () => {
    const repository = new KnexOAuthAuthorizationCodeRepository(knex);
    const now = new Date();
    await repository.create({
      id: "00000000-0000-4000-8000-000000000004",
      userId: "00000000-0000-4000-8000-000000000001",
      sourceSessionId: "00000000-0000-4000-8000-000000000002",
      codeHash: "44".repeat(32),
      clientId: "gaia-cli",
      redirectUri: "http://127.0.0.1:43121/callback",
      codeChallenge: "challenge",
      codeChallengeMethod: "S256",
      scopes: ["openid"],
      assuranceLevel: "baseline",
      authenticationMethods: ["pwd"],
      authenticatedAt: now,
      expiresAt: new Date(now.getTime() - 1),
      createdAt: now,
    });

    expect(await repository.consume("00000000-0000-4000-8000-000000000004", now)).to.equal(false);
  });

  it("does not consume a code after its source session is revoked or version-stale", async () => {
    const repository = new KnexOAuthAuthorizationCodeRepository(knex);
    const now = new Date();
    const createCode = (id: string, codeHash: string) => repository.create({
      id,
      userId: "00000000-0000-4000-8000-000000000001",
      sourceSessionId: "00000000-0000-4000-8000-000000000002",
      codeHash,
      clientId: "gaia-ios",
      redirectUri: "https://app.example.test/oauth/native/ios/callback",
      codeChallenge: "challenge",
      codeChallengeMethod: "S256",
      scopes: ["openid"],
      assuranceLevel: "baseline",
      authenticationMethods: ["pwd"],
      authenticatedAt: now,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
    });

    await createCode("00000000-0000-4000-8000-000000000005", "55".repeat(32));
    await knex("auth_sessions").where({ id: "00000000-0000-4000-8000-000000000002" }).update({ revokedAt: now });
    expect(await repository.consume("00000000-0000-4000-8000-000000000005", now)).to.equal(false);

    await knex("auth_sessions").where({ id: "00000000-0000-4000-8000-000000000002" }).update({ revokedAt: null });
    await knex("users").where({ id: "00000000-0000-4000-8000-000000000001" }).update({ authSessionVersion: 1 });
    await createCode("00000000-0000-4000-8000-000000000006", "66".repeat(32));
    expect(await repository.consume("00000000-0000-4000-8000-000000000006", now)).to.equal(false);
  });
});

function createRecord(overrides: Partial<OAuthAuthorizationCodeRecord>): OAuthAuthorizationCodeRecord {
  const now = new Date();
  return {
    id: "00000000-0000-4000-8000-000000000007",
    userId: "00000000-0000-4000-8000-000000000001",
    sourceSessionId: "00000000-0000-4000-8000-000000000002",
    codeHash: "77".repeat(32),
    clientId: "gaia-ios",
    redirectUri: "https://app.example.test/oauth/native/ios/callback",
    codeChallenge: "challenge",
    codeChallengeMethod: "S256",
    scopes: ["openid"],
    assuranceLevel: "baseline",
    authenticationMethods: ["pwd"],
    authenticatedAt: now,
    expiresAt: new Date(now.getTime() + 60_000),
    createdAt: now,
    ...overrides,
  };
}
