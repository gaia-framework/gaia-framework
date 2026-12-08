import assert from "node:assert/strict";
import sinon from "sinon";
import type { ConfigService } from "@gaia-framework/config";
import type { OAuthTokenStore } from "../../../../shared/interfaces/OauthTokenStore.js";
import { McpClient } from "../client/McpClient.js";
import { UserMcpServers } from "./UserMcpServers.js";
import { userMcpFunctions } from "../../ai/tools/implementations/mcp/userMcpFunctions.js";
import type { ToolExecutionContext } from "../../../domain/models/tools/ToolExecutionContext.js";

describe("Personal endpoint dispatch authority", () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function setup() {
    const client = sandbox.createStubInstance(McpClient);
    const session = { listTools: sandbox.stub().resolves({ tools: [] }), callTool: sandbox.stub().resolves({ content: [] }) };
    client.connect.resolves(session);
    client.closePersonalSession.resolves();
    const saved = { id: "row-1", credentialVersion: 1, metadata: { label: "Docs", url: "https://docs.example/mcp", tools: ["search"] } };
    const tokens = { getTokens: sandbox.stub().resolves([saved]) };
    const servers = new UserMcpServers({} as ConfigService, tokens as unknown as OAuthTokenStore, client);
    const policy = sandbox.stub(servers, "policy").returns({ mode: "approved-origins", origins: ["https://docs.example"] });
    const specs = userMcpFunctions(servers);
    const id = "a".repeat(32);
    const invoke = (kind: "call" | "cursor" | "first", context?: ToolExecutionContext) => {
      const spec = specs.find(s => s.schema.name === (kind === "call" ? "user_mcp_call_tool" : "user_mcp_list_tools"))!;
      const args = kind === "call" ? { id, name: "search", arguments: { q: "docs" } } : { id, ...(kind === "cursor" && { cursor: "page-2" }) };
      return Promise.resolve(spec.handler(args, "owner", undefined, context));
    };
    return { client, servers, session, invoke, saved, tokens, policy, id };
  }

  it('exposes a credential revision for an owned enabled operation without opening an endpoint session', async () => {
    const { servers, tokens, saved, id, client } = setup();
    const prior = await servers.workflowGrantIdentity('owner', id, 'search');
    tokens.getTokens.resolves([{ ...saved, credentialVersion: 2 }]);
    assert.notEqual(await servers.workflowGrantIdentity('owner', id, 'search'), prior);
    tokens.getTokens.resolves([]);
    await assert.rejects(servers.workflowGrantIdentity('other', id, 'search'), { statusCode: 404 });
    sinon.assert.notCalled(client.connect);
  });

  for (const kind of ["call", "cursor"] as const) {
    it(`preserves revoked approval and sends no ${kind} after setup`, async () => {
      const { client, session, invoke } = setup();
      const revoked = new Error("Approval withdrawn");
      const authorizeDispatch = sandbox.stub().rejects(revoked);
      await assert.rejects(invoke(kind, { userId: "owner", authorizeDispatch }), error => error === revoked);
      sinon.assert.callOrder(client.connect, authorizeDispatch, client.closePersonalSession);
      sinon.assert.notCalled(session.listTools);
      sinon.assert.notCalled(session.callTool);
      await assert.rejects(invoke(kind), { code: "tool_approval_required" });
    });

    it(`honors cancellation during the final approval check for ${kind}`, async () => {
      const { session, invoke } = setup();
      const controller = new AbortController();
      const cancelled = new Error("Cancelled");
      await assert.rejects(invoke(kind, { userId: "owner", abortSignal: controller.signal,
        authorizeDispatch: async () => controller.abort(cancelled) }), error => error === cancelled);
      sinon.assert.notCalled(session.listTools);
      sinon.assert.notCalled(session.callTool);
    });
  }

  it("checks the selected tool again after approval", async () => {
    const { invoke, session, tokens, saved, id } = setup();
    await assert.rejects(invoke("call", { userId: "owner", authorizeDispatch: async () => {
      tokens.getTokens.resolves([{ ...saved, metadata: { ...saved.metadata, tools: ["other"] } }]);
    } }), { statusCode: 403 });
    assert.deepEqual(tokens.getTokens.args, [["owner", "mcp-user-server", id], ["owner", "mcp-user-server", id]]);
    sinon.assert.notCalled(session.callTool);
  });

  for (const change of ["deleted", "recreated", "rotated"] as const) {
    it(`closes the original session when the selected credential was ${change}`, async () => {
      const { invoke, session, client, tokens, saved } = setup();
      await assert.rejects(invoke("cursor", { userId: "owner", authorizeDispatch: async () => {
        const replacement = change === "recreated" ? { ...saved, id: "row-2" } : { ...saved, credentialVersion: 2 };
        tokens.getTokens.resolves(change === "deleted" ? [] : [replacement]);
      } }), change === "deleted" ? { statusCode: 404 } : { code: "mcp_connection_changed", outcome: "not_executed" });
      sinon.assert.notCalled(session.listTools);
      sinon.assert.calledOnceWithExactly(client.closePersonalSession, session);
    });
  }

  it("rechecks endpoint policy after session setup even for first-page discovery", async () => {
    const { invoke, session, client, policy } = setup();
    client.connect.callsFake(async () => {
      policy.returns({ mode: "approved-origins", origins: [] });
      return session;
    });
    await assert.rejects(invoke("first"), { statusCode: 404 });
    sinon.assert.notCalled(session.listTools);
    sinon.assert.calledOnceWithExactly(client.closePersonalSession, session);
  });

  it("allows first-page discovery and sends an approved cursor after rechecking", async () => {
    const { session, invoke } = setup();
    await invoke("first");
    const authorizeDispatch = sandbox.stub().resolves();
    await invoke("cursor", { userId: "owner", authorizeDispatch });
    assert.deepEqual(session.listTools.args, [[{ cursor: undefined }], [{ cursor: "page-2" }]]);
    assert(authorizeDispatch.firstCall.calledBefore(session.listTools.secondCall));
  });
});
