import { ConfigService } from "@gaia-framework/config";
import assert from "node:assert/strict";
import { expect } from "chai";
import sinon from "sinon";
import { PersonalMcpConnections } from "./PersonalMcpConnections.js";
import { McpClient } from "../client/McpClient.js";
import type { McpRemoteServer } from "../../../domain/models/mcp/index.js";
import { OAuthRefreshRejectedError, type OAuthTokenStore, type OAuthTempStateStore } from "../../../../shared/interfaces/OauthTokenStore.js";
import { type Client, UnauthorizedError } from "@modelcontextprotocol/client";

const server: McpRemoteServer = {
  type: "http", url: "https://profiles.example/mcp", enabled: true,
  authorization: { mode: "user-oauth", issuer: "https://issuer.example", clientId: "gaia", redirectUri: "https://gaia.example/integrations" },
};

describe("Personal MCP credential boundaries", () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function setup() {
    const tokens = { getTokens: sandbox.stub(), refreshCredential: sandbox.stub(), markReconnectRequired: sandbox.stub().resolves() };
    const mcp = sandbox.createStubInstance(McpClient);
    const state = { getTempState: sandbox.stub(), consumeTempState: sandbox.stub() };
    const accounts = new PersonalMcpConnections(tokens as unknown as OAuthTokenStore, state as unknown as OAuthTempStateStore, mcp, sandbox.createStubInstance(ConfigService));
    return { accounts, tokens, state, mcp };
  }

  it("rejects shared credentials, stdio, and cleartext non-loopback resources", () => {
    const { accounts } = setup();
    for (const invalid of [
      { ...server, headers: { Authorization: "shared" } }, { ...server, env: {} },
      { ...server, type: "stdio" as const, command: "example", args: [] }, { ...server, url: "http://service.example/mcp" },
    ]) expect(() => accounts.register("profiles", invalid)).to.throw("Invalid personal MCP server configuration");
    expect(accounts.ids()).to.deep.equal([]);
  });

  it("selects the grant by owner and configuration even when the visible server ID is reused", async () => {
    const { accounts, tokens, mcp } = setup();
    accounts.register("profiles", server);
    const client = {} as Client;
    mcp.connect.resolves(client);
    mcp.closePersonalSession.resolves();
    tokens.getTokens.resolves([{ accessToken: "alice-token" }]);
    await accounts.withClient("alice", "profiles", async () => "ok");
    const [owner, provider, binding] = tokens.getTokens.firstCall.args;
    expect([owner, provider]).to.deep.equal(["alice", "mcp"]);
    expect(mcp.connect.firstCall.args[1]).to.have.deep.property("headers", { Authorization: "Bearer alice-token" });
    sinon.assert.calledOnceWithExactly(mcp.closePersonalSession, client);
    accounts.register("profiles", { ...server, url: "https://replacement.example/mcp" });
    tokens.getTokens.resolves([]);
    await assert.rejects(accounts.withClient("bob", "profiles", async () => "unreachable"));
    expect(tokens.getTokens.lastCall.args[0]).to.equal("bob");
    expect(tokens.getTokens.lastCall.args[2]).not.to.equal(binding);
    sinon.assert.calledOnce(mcp.connect);
  });

  it("uses an access-only grant until its actual expiry", async () => {
    const { accounts, tokens, mcp } = setup();
    const clock = sandbox.useFakeTimers();
    accounts.register("profiles", server);
    tokens.getTokens.resolves([{ accessToken: "test-token", expiresAt: new Date(Date.now() + 1_000) }]);
    mcp.connect.resolves({} as Client);
    mcp.closePersonalSession.resolves();
    expect(await accounts.withClient("alice", "profiles", async () => "ok")).to.equal("ok");
    clock.tick(1_000);
    await assert.rejects(accounts.withClient("alice", "profiles", async () => "unexpected"), /Connect this MCP server/);
    sinon.assert.calledOnce(mcp.connect);
  });

  it("asks the owner to reconnect on the first rejected refresh", async () => {
    const { accounts, tokens, mcp } = setup();
    accounts.register("profiles", server);
    tokens.getTokens.resolves([{ accessToken: "old", refreshToken: "revoked", expiresAt: new Date(0) }]);
    tokens.refreshCredential.rejects(new OAuthRefreshRejectedError("invalid_grant"));
    await assert.rejects(accounts.withClient("alice", "profiles", async () => "unexpected"),
      { statusCode: 409, message: "Connect this MCP server in Integrations." });
    sinon.assert.notCalled(mcp.connect);
  });

  it("marks only the rejected credential for reconnection", async () => {
    const { accounts, tokens, mcp } = setup();
    accounts.register("profiles", server);
    const credential = { accessToken: "synthetic", credentialVersion: 3 };
    tokens.getTokens.resolves([credential]);
    mcp.connect.rejects(new UnauthorizedError("Unauthorized"));
    await assert.rejects(accounts.withClient("alice", "profiles", async () => "unreachable"));
    sinon.assert.calledOnceWithExactly(tokens.markReconnectRequired, credential, "resource_unauthorized");
  });
});
