import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { McpClient } from "../../../src/core/infrastructure/mcp/client/McpClient.js";

describe("Current MCP revision over Streamable HTTP", function () {
  this.timeout(20000);

  it("discovers and calls a 2026-07-28-only server with request-scoped SSE replies", async () => {
    const revision = "2026-07-28";
    const observed: { method: string | null; version: string | null }[] = [];
    let calls = 0;
    const provider = createMcpHandler(() => {
      const service = new McpServer({ name: "reference", version: "1" }, { supportedProtocolVersions: [revision] });
      service.registerTool("reference", { description: "Get the reference" }, () => {
        calls++;
        return { content: [{ type: "text", text: "reference-result" }] };
      });
      return service;
    }, { legacy: "reject", responseMode: "sse" });
    const handle = toNodeHandler({ fetch(request) {
      observed.push({ method: request.headers.get("mcp-method"), version: request.headers.get("mcp-protocol-version") });
      return provider.fetch(request);
    } });
    const server = createServer((req, res) => void handle(req, res));
    server.listen(Number(process.env.MCP_TEST_REVISION_PORT || 0), "127.0.0.1");
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const config: Record<string, string | undefined> = {
      "mcp.privateOrigins": origin, "mcp.executionMode": process.env.MCP_EXECUTION_MODE, "mcp.gateway.url": process.env.MCP_GATEWAY_URL,
      "mcp.gateway.caFile": process.env.MCP_GATEWAY_CA_FILE, "mcp.gateway.certFile": process.env.MCP_GATEWAY_CERT_FILE,
      "mcp.gateway.keyFile": process.env.MCP_GATEWAY_KEY_FILE,
    };
    const adapter = new McpClient({ getString: (key: string) => config[key], getOptional: (key: string) => config[key] } as never);
    let session;
    try {
      session = await adapter.connect("reference", { type: "http", url: origin + "/mcp", enabled: true });
      assert.equal((await adapter.listTools(session)).tools[0].name, "reference");
      assert.deepEqual((await adapter.callTool(session, "reference", {}, "test-owner")).content, [{ type: "text", text: "reference-result" }]);
      assert.equal(calls, 1);
      for (const method of ["server/discover", "tools/list", "tools/call"]) {
        assert(observed.some(request => request.method === method && request.version === revision), method);
      }
    } finally {
      if (session) await adapter.close(session);
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
