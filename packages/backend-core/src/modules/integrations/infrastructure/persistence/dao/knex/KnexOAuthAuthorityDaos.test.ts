import { expect } from "chai";
import { rejects } from "node:assert/strict";
import { once } from "node:events";
import createKnex, { type Knex } from "knex";
import type { ConfigService } from "@gaia-framework/config";
import { up as createOAuthTokens } from "../../db/knex/migrations/oauth_tokens/20260201220535_create_oauth_tokens_table.js";
import { up as addRefreshCoordination } from "../../db/knex/migrations/oauth_tokens/20260801000100_add_refresh_coordination.js";
import { up as createOAuthTempStates } from "../../db/knex/migrations/oauth_temp_states/20260201223720_create_oauth_temp_state_table.js";
import { up as indexMcpExpiry } from "../../db/knex/migrations/oauth_temp_states/20261130010000_index_mcp_consent_expiry.js";
import { KnexOAuthTempStateDao } from "./KnexOAuthTempStateDao.js";
import { KnexOAuthTokenDao } from "./KnexOAuthTokenDao.js";

describe("Knex OAuth authority DAOs", () => {
  let knex: Knex;

  beforeEach(async () => {
    knex = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });

    await createOAuthTempStates(knex);
    await createOAuthTokens(knex);
    await addRefreshCoordination(knex);
  });

  afterEach(async () => {
    await knex.destroy();
  });

  it("uses the MCP expiry index to prune the oldest eligible states in batches", async () => {
    const dao = new KnexOAuthTempStateDao(knex);
    const cutoff = new Date(10_000);
    for (const [state, expiresAt] of [
      ["mcp-receipt-old", 1000], ["mcp-newer", 2000], ["mcp-live", 11_000], ["other-flow", 1000],
    ] as const) {
      await dao.createTempState("owner", state, { expiresAt });
    }
    await indexMcpExpiry(knex);
    const nextQuery = once(knex, "query");
    expect(await dao.pruneExpiredMcpStates(cutoff, 1)).to.equal(1);
    const [query] = await nextQuery;
    const plan: { detail: string }[] = await knex.raw("EXPLAIN QUERY PLAN " + query.sql, query.bindings);
    const steps = plan.map(row => row.detail).join("\n");
    expect(steps).to.match(/SEARCH oauth_temp_states USING (?:COVERING )?INDEX oauth_temp_states_mcp_expiry_idx/);
    expect(steps).not.to.match(/SCAN oauth_temp_states|USE TEMP B-TREE/);
    expect(await knex("oauth_temp_states").orderBy("state").pluck("state"))
      .to.deep.equal(["mcp-live", "mcp-newer", "other-flow"]);
  });

  it("consumes OAuth callback state exactly once", async () => {
    const first = new KnexOAuthTempStateDao(knex);
    const second = new KnexOAuthTempStateDao(knex);

    await first.createTempState("user-1", "state-1", { expiresAt: Date.now() + 60_000 });

    const results = await Promise.all([
      first.consumeTempState("state-1"),
      second.consumeTempState("state-1"),
    ]);

    expect(results.filter(Boolean)).to.have.length(1);
  });

  it("persists an opaque OAuth continuation through create, read, and consume", async () => {
    const dao = new KnexOAuthTempStateDao(knex);
    const continuation = { kind: "github_app_installation_link", installationId: "42" };

    await dao.createTempState("user-1", "state-continuation", {
      expiresAt: Date.now() + 60_000,
      continuation,
    });

    expect((await dao.getTempState("state-continuation"))?.continuation).to.deep.equal(continuation);
    expect((await dao.consumeTempState("state-continuation"))?.continuation).to.deep.equal(continuation);
    expect(await dao.consumeTempState("state-continuation")).to.be.null;
  });

  it("clears the previous grant's refresh authority when reconnecting a personal MCP account", async () => {
    const dao = new KnexOAuthTokenDao(configService, knex);
    const account = { userId: "owner", provider: "mcp", providerAccountId: "tasks",
      providerAccountUsername: "tasks", authType: "oauth" as const };
    await dao.storeTokens({ ...account, accessToken: "old", refreshToken: "old-refresh",
      expiresAt: new Date(), scopes: ["write"] });
    const replaced = await dao.storeTokens({ ...account, accessToken: "new" }, true);
    expect(replaced.accessToken).to.equal("new");
    expect(replaced.refreshToken).to.be.undefined;
    expect(replaced.expiresAt).to.be.undefined;
    expect(replaced.scopes ?? []).to.deep.equal([]);
  });

  it("can clear the old access token expiry while retaining an unrotated refresh token", async () => {
    const dao = new KnexOAuthTokenDao(configService, knex);
    const expiry = new Date(Date.now() - 60_000);
    const saved = await dao.storeTokens({ userId: "alice", provider: "mcp", providerAccountId: "tasks", providerAccountUsername: "tasks",
      authType: "oauth", accessToken: "old", refreshToken: "persistent", expiresAt: expiry });
    const now = new Date();
    const version = saved.credentialVersion ?? 0;
    await dao.claimRefresh(saved.id, version, "lease", new Date(now.getTime() + 15_000), now);
    const replaced = await dao.completeRefresh(saved.id, version, "lease", { accessToken: "renewed", expiresAt: null }, now);
    expect(replaced?.accessToken).to.equal("renewed");
    expect(replaced?.refreshToken).to.equal("persistent");
    expect((await dao.findById(saved.id))?.expiresAt).to.be.undefined;
  });

  it("materializes SQLite primary flags as domain booleans on writes and reads", async () => {
    const dao = new KnexOAuthTokenDao(
      configService,
      knex,
    );

    for (const isPrimary of [false, true]) {
      const saved = await dao.storeTokens({
        userId: "primary-owner",
        provider: "google",
        providerAccountId: `primary-${isPrimary}`,
        providerAccountUsername: "synthetic@example.test",
        authType: "oauth",
        isPrimary,
      });
      const raw = await knex("oauth_tokens").where({ id: saved.id }).first();

      expect(raw.isPrimary).to.equal(isPrimary ? 1 : 0);
      expect(saved.isPrimary).to.equal(isPrimary);

      expect((await dao.findById(saved.id))?.isPrimary).to.equal(isPrimary);
    }

    expect((await dao.findAllByUser("primary-owner")).map(row => row.isPrimary))
      .to.deep.equal([false, true]);
    expect((await dao.getTokens("primary-owner", "google")).map(row => row.isPrimary))
      .to.deep.equal([false, true]);
  });

  it("selects a GitHub connection without promoting its matching App user authorization", async () => {
    const dao = new KnexOAuthTokenDao(configService, knex);
    const account = { userId: "owner", provider: "github", providerAccountId: "7", providerAccountUsername: "octocat" };
    const grant = await dao.storeTokens({ ...account, authType: "app_oauth", isPrimary: true });
    const oauth = await dao.storeTokens({ ...account, authType: "oauth", isPrimary: true });
    const installation = await dao.storeTokens({ ...account, authType: "app_installation", providerAccountId: "42" });

    // Previous versions marked both rows primary when they shared a GitHub user ID.
    const primaryIds = async () => (await dao.getTokens(account.userId, account.provider))
      .filter(token => token.isPrimary)
      .map(token => token.id);
    expect(await primaryIds()).to.deep.equal([oauth.id]);

    await dao.setPrimaryAccount(account.userId, account.provider, "42");
    expect(await primaryIds()).to.deep.equal([installation.id]);

    await dao.setPrimaryAccount(account.userId, account.provider, "7");
    expect(await primaryIds()).to.deep.equal([oauth.id]);
    const storedGrant = await knex("oauth_tokens").where({ id: grant.id }).first();
    expect(storedGrant.isPrimary).to.equal(0);
  });

  it("keeps the current primary when a GitHub ID is authorization-only or ambiguous", async () => {
    const dao = new KnexOAuthTokenDao(configService, knex);
    const account = { userId: "owner", provider: "github", providerAccountId: "7", providerAccountUsername: "octocat" };
    const primary = await dao.storeTokens({
      ...account, authType: "app_installation", providerAccountId: "42", isPrimary: true,
    });
    await dao.storeTokens({ ...account, authType: "app_oauth", isPrimary: true });
    const anotherUser = await dao.storeTokens({ ...account, userId: "other", authType: "oauth", isPrimary: true });
    const anotherProvider = await dao.storeTokens({ ...account, provider: "spotify", authType: "oauth", isPrimary: true });

    await rejects(dao.setPrimaryAccount("owner", "github", "7"), { code: "account_not_found" });
    expect((await dao.findById(primary.id))?.isPrimary).to.equal(true);

    await dao.storeTokens({ ...account, authType: "oauth" });
    await dao.storeTokens({ ...account, authType: "app_installation" });
    await rejects(dao.setPrimaryAccount("owner", "github", "7"), { code: "ambiguous_account" });
    expect((await dao.findById(primary.id))?.isPrimary).to.equal(true);

    await dao.setPrimaryAccount("owner", "github", "42");
    expect((await dao.findById(anotherUser.id))?.isPrimary).to.equal(true);
    expect((await dao.findById(anotherProvider.id))?.isPrimary).to.equal(true);
  });

  it("exposes no default for conflicting legacy GitHub primaries without changing the saved links", async () => {
    const dao = new KnexOAuthTokenDao(configService, knex);
    const account = { userId: "owner", provider: "github", providerAccountId: "7", providerAccountUsername: "octocat" };
    const grant = await dao.storeTokens({ ...account, authType: "app_oauth", isPrimary: true });
    const oauth = await dao.storeTokens({ ...account, authType: "oauth", isPrimary: true });
    const link = await dao.storeTokens({
      ...account,
      authType: "app_installation",
      isPrimary: true,
      metadata: { authorizingCredentialId: grant.id },
    });
    const spotify = await dao.storeTokens({ ...account, provider: "spotify", authType: "oauth", isPrimary: true });

    const github = await dao.getTokens("owner", "github");
    expect(github.map(token => token.id)).to.have.members([oauth.id, link.id, grant.id]);
    expect(github.some(token => token.isPrimary)).to.equal(false);
    const all = await dao.findAllByUser("owner");
    expect(all.filter(token => token.isPrimary).map(token => token.id)).to.deep.equal([spotify.id]);

    const explicit = await dao.getTokens("owner", "github", "7");
    expect(explicit.find(token => token.authType === "app_installation")?.metadata?.authorizingCredentialId)
      .to.equal(grant.id);
    expect(await knex("oauth_tokens").where({ provider: "github", isPrimary: true }).pluck("id"))
      .to.have.members([oauth.id, link.id, grant.id]);
  });

  it("claims and renews provider refresh authority with token and version checks", async () => {
    const first = new KnexOAuthTokenDao(configService, knex);
    const second = new KnexOAuthTokenDao(configService, knex);

    const credential = await first.storeTokens({
      userId: "user-1",
      provider: "github",
      providerAccountId: "account-1",
      providerAccountUsername: "octocat",
      accessToken: "access",
      refreshToken: "refresh",
      authType: "oauth",
      metadata: {},
    });

    const now = new Date();
    const version = credential.credentialVersion ?? 0;

    const results = await Promise.all([
      first.claimRefresh(credential.id, version, "lease-1", new Date(now.getTime() + 15_000), now),
      second.claimRefresh(credential.id, version, "lease-2", new Date(now.getTime() + 15_000), now),
    ]);

    const winner = results.find(Boolean);

    expect(results.filter(Boolean)).to.have.length(1);
    expect(winner).to.not.be.undefined;
    expect(winner?.credentialVersion).to.equal(version);

    const winningLease = winner?.refreshLeaseToken as string;
    const winningVersion = winner?.credentialVersion as number;

    expect(await first.renewRefresh(
      credential.id,
      winningVersion,
      winningLease,
      new Date(now.getTime() + 30_000),
      new Date(now.getTime() + 1_000),
    )).to.equal(true);
    expect(await second.renewRefresh(
      credential.id,
      winningVersion,
      winningLease === "lease-1" ? "lease-2" : "lease-1",
      new Date(now.getTime() + 30_000),
      new Date(now.getTime() + 1_000),
    )).to.equal(false);
  });

  it("releases a transient refresh lease without publishing a new credential version", async () => {
    const dao = new KnexOAuthTokenDao(configService, knex);

    const credential = await dao.storeTokens({
      userId: "user-1",
      provider: "github",
      providerAccountId: "account-1",
      providerAccountUsername: "octocat",
      accessToken: "access",
      refreshToken: "refresh",
      authType: "oauth",
      metadata: {},
    });

    const version = credential.credentialVersion ?? 0;
    const now = new Date();

    const claimed = await dao.claimRefresh(
      credential.id,
      version,
      "lease-1",
      new Date(now.getTime() + 15_000),
      now,
    );

    expect(claimed?.credentialVersion).to.equal(version);

    await dao.releaseRefresh(credential.id, "lease-1");
    const released = await dao.findById(credential.id);

    expect(released?.credentialVersion).to.equal(version);
    expect(released?.refreshLeaseToken).to.be.null;
  });

  it("deletes a private credential only for the asserted owning user", async () => {
    const dao = new KnexOAuthTokenDao(configService, knex);

    const first = await dao.storeTokens({
      userId: "user-1", provider: "github", providerAccountId: "shared-installation",
      providerAccountUsername: "shared-org", authType: "app_installation", metadata: {},
    });
    const second = await dao.storeTokens({
      userId: "user-2", provider: "github", providerAccountId: "shared-installation",
      providerAccountUsername: "shared-org", authType: "app_installation", metadata: {},
    });

    await dao.deleteCredential("user-1", first.id);

    expect(await dao.findById(first.id)).to.be.null;
    expect((await dao.findById(second.id))?.userId).to.equal("user-2");
  });

  it("creates one private link under concurrent same-user callbacks", async () => {
    const first = new KnexOAuthTokenDao(configService, knex);
    const second = new KnexOAuthTokenDao(configService, knex);
    const value = {
      userId: "user-1", provider: "github", providerAccountId: "42",
      providerAccountUsername: "shared-org", authType: "app_installation" as const, metadata: {},
    };

    const results = await Promise.all([
      first.storeTokensIfAbsent(value),
      second.storeTokensIfAbsent(value),
    ]);

    expect(results.filter(result => result.created)).to.have.length(1);
    expect(results[0].credential.id).to.equal(results[1].credential.id);
  });

  it("serializes lifecycle metadata updates and heals malformed legacy metadata", async () => {
    const dao = new KnexOAuthTokenDao(configService, knex);

    const credential = await dao.storeTokens({
      userId: "user-1",
      provider: "github",
      providerAccountId: "installation-1",
      providerAccountUsername: "shared-org",
      authType: "app_installation",
      metadata: {},
    });
    await knex("oauth_tokens").where({ id: credential.id }).update({
      metadata: "{malformed",
      credentialVersion: 7,
      refreshLeaseToken: "stale-lease",
      refreshLeaseExpiresAt: new Date(Date.now() + 60_000),
    });

    await dao.updateMetadataByProviderAccountId("github", "installation-1", {
      suspended: true,
    });

    const row = await knex("oauth_tokens").where({ id: credential.id }).first();

    const metadata = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata;

    expect(metadata).to.deep.equal({ suspended: true });
    expect(row.credentialVersion).to.equal(8);
    expect(row.refreshLeaseToken).to.be.null;
    expect(row.refreshLeaseExpiresAt).to.be.null;
  });
});

const configService = {
  getString(key: string): string {
    if (key !== "integrations.oauthTokenEncryptionKey") throw new Error(`Unexpected configuration key: ${key}`);
    return "00".repeat(32);
  },
} as ConfigService;
