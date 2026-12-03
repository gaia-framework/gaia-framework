import assert from "node:assert/strict";
import { encrypt } from "../../../src/shared/utils/crypto.js";
import { receiveAppleMcpConsent } from "../../../src/core/infrastructure/mcp/services/AppleMcpConsent.js";
import { McpConsentRetentionTask } from "../../../src/modules/integrations/infrastructure/maintenance/McpConsentRetentionTask.js";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";
import knex from "knex";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { McpClient } from "../../../src/core/infrastructure/mcp/client/McpClient.js";
import { PersonalMcpConnections } from "../../../src/core/infrastructure/mcp/services/PersonalMcpConnections.js";
import { PersonalMcpController } from "../../../src/modules/integrations/infrastructure/api/PersonalMcpController.js";
import { OAuthTokenAppService } from "../../../src/modules/integrations/application/services/oauth/OAuthTokenAppService.js";
import { KnexOAuthTempStateDao } from "../../../src/modules/integrations/infrastructure/persistence/dao/knex/KnexOAuthTempStateDao.js";
import { KnexOAuthTokenDao } from "../../../src/modules/integrations/infrastructure/persistence/dao/knex/KnexOAuthTokenDao.js";
import { OAuthTokenRepositoryImpl } from "../../../src/modules/integrations/infrastructure/persistence/repositories/OAuthTokenRepositoryImpl.js";
import { up as createStates } from "../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/oauth_temp_states/20260201223720_create_oauth_temp_state_table.js";
import { up as createTokens } from "../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/oauth_tokens/20260201220535_create_oauth_tokens_table.js";
import { up as addCoordination } from "../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/oauth_tokens/20260801000100_add_refresh_coordination.js";

describe("Personal MCP OAuth refresh", () => {
  it("keeps an abandoned Apple exchange encrypted and prunes it without another callback", async () => {
    const db = knex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    try {
      await createStates(db);
      const states = new KnexOAuthTempStateDao(db);
      const key = Buffer.from("12".repeat(32), "hex");
      const verifier = "private-fixture-verifier";
      const code = "abandoned-provider-code";
      const issuer = "https://issuer.example";
      const start = "mcp-abandoned";
      const now = Date.now();
      await states.createTempState("owner", start, {
        expiresAt: now + 600_000,
        continuation: { appleSessionId: "session", issuer, sealedVerifier: encrypt(verifier, key) },
      });
      const receipt = await receiveAppleMcpConsent(states, { state: start, code, issuer }, key);
      const [row] = await db("oauth_temp_states").select("*");
      assert(row.state.startsWith("mcp-receipt-"));
      assert.equal(row.codeVerifier, null);
      assert(JSON.parse(row.continuation).sealedCode);
      for (const value of [code, verifier, receipt]) assert(!JSON.stringify(row).includes(value));

      await states.createTempState("owner", "mcp-live", { expiresAt: now + 600_000 });
      await states.createTempState("owner", "other-flow", { expiresAt: now });
      const task = new McpConsentRetentionTask(states);
      const sweep = (time: number) => task.run({ now: new Date(time), trigger: "interval" });
      const expiresAt = Number(row.expiresAt);
      assert.deepEqual((await sweep(expiresAt - 1)).details, { deleted: 0 });
      assert.deepEqual((await sweep(expiresAt)).details, { deleted: 1 });
      assert.equal(await states.getTempState(row.state), null);
      assert(await states.getTempState("mcp-live"));
      assert(await states.getTempState("other-flow"));
    } finally { await db.destroy(); }
  });

  it("uses the renewed token twice when the provider omits its lifetime and refresh token", async () => {
    const app = express();
    const grants: string[] = [];
    const redirects: string[] = [];
    const registrations: string[][] = [];
    let issuer: string;
    app.get("/.well-known/oauth-authorization-server", (_, res) => res.json({
      issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token", registration_endpoint: issuer + "/register",
      response_types_supported: ["code"], code_challenge_methods_supported: ["S256"],
    }));
    app.post("/register", express.json(), (req, res) => {
      if (req.body.redirect_uris.length !== 1) return res.status(400).json({ error: "invalid_redirect_uri" });
      registrations.push(req.body.redirect_uris);
      res.status(201).json({ ...req.body, client_id: "dynamic-" + registrations.length });
    });
    app.post("/token", express.urlencoded({ extended: false }), (req, res) => {
      grants.push(req.body.grant_type);
      if (req.body.grant_type === "authorization_code") redirects.push(req.body.redirect_uri);
      res.json(req.body.grant_type === "authorization_code"
        ? { access_token: "initial", refresh_token: "persistent", token_type: "Bearer", expires_in: 1 }
        : { access_token: "renewed", token_type: "Bearer" });
    });
    const server = app.listen(0, "127.0.0.1");
    const db = knex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    try {
      await once(server, "listening");
      issuer = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
      await createStates(db);
      await createTokens(db);
      await addCoordination(db);
      const config = sinon.createStubInstance(ConfigService);
      config.getString.withArgs("integrations.oauthTokenEncryptionKey").returns("12".repeat(32));
      const store = new OAuthTokenAppService(new OAuthTokenRepositoryImpl(new KnexOAuthTokenDao(config, db)));
      const client = sinon.createStubInstance(McpClient);
      client.privateOrigins.returns([issuer]);
      client.connect.resolves({ listTools: sinon.stub().resolves({ tools: [] }), callTool: sinon.stub() });
      client.closePersonalSession.resolves();
      const states = new KnexOAuthTempStateDao(db);
      const accounts = new PersonalMcpConnections(store, states, client, config);
      accounts.register("tasks", { enabled: true, type: "http", url: issuer + "/mcp",
        authorization: { mode: "user-oauth", issuer, redirectUri: "https://gaia.example/integrations", clientId: "gaia" } });
      await assert.rejects(accounts.start("alice", "tasks", "gaia-android"), { statusCode: 409 });
      const { state } = await accounts.start("alice", "tasks");
      await accounts.finish("alice", "tasks", state, "fixture-code", issuer);
      await accounts.withClient("alice", "tasks", session => session.listTools());
      await accounts.withClient("alice", "tasks", session => session.listTools());
      assert.deepEqual(grants, ["authorization_code", "refresh_token"]);
      assert.equal(client.connect.callCount, 2);
      for (const [, endpoint] of client.connect.args) {
        assert(endpoint.type === "http");
        assert.equal(endpoint.headers?.Authorization, "Bearer renewed");
      }
      const [saved] = await store.getTokens("alice", "mcp");
      assert.equal(saved.expiresAt, undefined);
      assert.equal(saved.refreshToken, "persistent");

      const nativeRedirectUris = {
        "gaia-android": "https://mobile.example/android", "gaia-ios": "https://gaia.example/api/v1/integrations/mcp/native/ios/callback",
        "gaia-winui": "com.gaiaframework.desktop.qa:/oauth/mcp/callback",
      };
      accounts.register("tasks", { enabled: true, type: "http", url: issuer + "/mcp",
        authorization: { mode: "user-oauth", issuer, redirectUri: "https://gaia.example/integrations", clientId: "gaia", nativeRedirectUris } });
      assert.deepEqual(await accounts.list("alice"), [{ id: "tasks", connected: true }]);
      for (const [clientId, uri] of Object.entries(nativeRedirectUris)) {
        const attempt = await accounts.start("alice", "tasks", clientId, "session-a");
        assert.equal(new URL(attempt.authorizationUrl).searchParams.get("redirect_uri"), uri);
        await assert.rejects(accounts.finish("bob", "tasks", attempt.state, "fixture-code", issuer));
        if (clientId === "gaia-ios") {
          await assert.rejects(accounts.finish("alice", "tasks", attempt.state, "fixture-code", issuer));
          const initial = await states.getTempState(attempt.state);
          assert(!initial?.codeVerifier && initial?.continuation?.sealedVerifier);
          const response = { state: attempt.state, code: "fixture-code", issuer };
          await assert.rejects(accounts.appleReturn({ ...response, issuer: "https://other.example" }));
          const receipt = await accounts.appleReturn(response);
          await assert.rejects(accounts.appleReturn(response));
          await assert.rejects(accounts.redeemApple("bob", "tasks", "session-a", attempt.state, receipt));
          await assert.rejects(accounts.redeemApple("alice", "tasks", "session-b", attempt.state, receipt));
          await assert.rejects(accounts.redeemApple("alice", "tasks", "session-a", "wrong", receipt));
          assert.equal(await accounts.redeemApple("alice", "tasks", "session-a", attempt.state, receipt), "connected");
          await assert.rejects(accounts.redeemApple("alice", "tasks", "session-a", attempt.state, receipt));
        } else {
          await assert.rejects(accounts.appleReturn({ state: attempt.state, code: "fixture-code", issuer }));
          await accounts.finish("alice", "tasks", attempt.state, "fixture-code", issuer);
        }
        await assert.rejects(accounts.finish("alice", "tasks", attempt.state, "fixture-code", issuer));
      }
      assert.deepEqual(redirects, ["https://gaia.example/integrations", ...Object.values(nativeRedirectUris)]);

      await assert.rejects(accounts.start("bob", "tasks", "gaia-ios"), { statusCode: 409 });
      const declined = await accounts.start("bob", "tasks", "gaia-ios", "session-b");
      const callbackPath = "/integrations/mcp/native/ios/callback";
      app.get(callbackPath, new PersonalMcpController(accounts).appleReturn);
      const denial = (providerIssuer?: string) => {
        const params = new URLSearchParams({ state: declined.state, error: "access_denied" });
        if (providerIssuer) params.set("iss", providerIssuer);
        return fetch(issuer + callbackPath + "?" + params, { redirect: "manual" });
      };
      for (const invalidIssuer of [undefined, issuer + "/"]) {
        const rejected = await denial(invalidIssuer);
        assert.equal(rejected.status, 400);
        assert.match(rejected.headers.get("content-type") ?? "", /^text\/plain/);
        assert(await states.getTempState(declined.state));
      }
      const denied = await denial(issuer);
      assert.equal(denied.status, 302);
      const returned = new URL(denied.headers.get("location")!);
      assert.equal(returned.protocol + returned.pathname, "com.gaiaframework.gaia:/mcp/callback");
      assert.equal(returned.searchParams.get("state"), declined.state);
      const receipt = returned.searchParams.get("receipt")!;
      const denialRow = await db("oauth_temp_states").whereLike("state", "mcp-receipt-%").first();
      assert.equal(denialRow.codeVerifier, null);
      assert.equal(JSON.parse(denialRow.continuation).sealedVerifier, undefined);
      assert.equal(await accounts.redeemApple("bob", "tasks", "session-b", declined.state, receipt), "denied");
      assert.deepEqual(await accounts.list("bob"), [{ id: "tasks", connected: false }]);
      await assert.rejects(accounts.redeemApple("bob", "tasks", "session-b", declined.state, receipt));
      const late = await accounts.start("bob", "tasks", "gaia-ios", "session-b");
      const lateReceipt = await accounts.appleReturn({ state: late.state, error: "access_denied", issuer });
      const clock = sinon.useFakeTimers({ now: Date.now() + 121_000, toFake: ["Date"] });
      try {
        await assert.rejects(accounts.redeemApple("bob", "tasks", "session-b", late.state, lateReceipt));
      } finally { clock.restore(); }
      const web = { mode: "user-oauth" as const, issuer, redirectUri: "https://gaia.example/integrations" };
      const resource = { enabled: true, type: "http" as const, url: issuer + "/mcp" };
      accounts.register("dynamic", { ...resource, authorization: web });
      await accounts.start("alice", "dynamic");
      accounts.register("dynamic", { ...resource, authorization: { ...web, nativeRedirectUris } });
      await accounts.start("alice", "dynamic", "gaia-winui");
      await accounts.start("bob", "dynamic", "gaia-ios", "session-b");
      await accounts.start("bob", "dynamic", "gaia-winui");
      await accounts.start("bob", "dynamic");
      assert.deepEqual(registrations, [[web.redirectUri], [nativeRedirectUris["gaia-winui"]], [nativeRedirectUris["gaia-ios"]]]);

    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await db.destroy();
    }
  });
});
