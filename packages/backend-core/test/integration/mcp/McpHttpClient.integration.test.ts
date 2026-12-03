import { expect } from "chai";
import express from "express";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { McpClient } from "../../../src/core/infrastructure/mcp/client/McpClient.js";

describe("MCP client over a local HTTP transport", function () {
  this.timeout(10_000);

  it("discovers and executes a typed tool exactly once through the production client", async () => {
    const provider = new McpServer({ name: "local-protocol-fixture", version: "1.0.0" });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID });
    let executions = 0;

    provider.registerTool("multiply", {
      description: "Multiply two integers in the isolated fixture.",
      inputSchema: { a: z.number().int(), b: z.number().int() },
    }, async ({ a, b }) => {
      executions += 1;
      return { content: [{ type: "text", text: String(a * b) }] };
    });

    await provider.connect(transport);
    const app = express();
    app.use(express.json());
    app.all("/mcp", async (request, response) => {
      await transport.handleRequest(request, response, request.body);
    });

    const server: Server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address() as AddressInfo;
    const adapter = new McpClient({ getOptional: (key: string) => key === 'mcp.privateOrigins' ? `http://127.0.0.1:${address.port}` : undefined } as never);
    let client: Awaited<ReturnType<McpClient["connect"]>> | undefined;

    try {
      client = await adapter.connect("local-fixture", {
        type: "http",
        enabled: true,
        url: `http://127.0.0.1:${address.port}/mcp`,
      });

      const tools = await adapter.listTools(client);
      expect(tools.tools.map(tool => tool.name)).to.deep.equal(["multiply"]);

      const result = await adapter.callTool(client, "multiply", { a: 19, b: 7 });
      expect(result.isError).not.to.equal(true);
      expect(result.content).to.deep.equal([{ type: "text", text: "133" }]);
      expect(executions).to.equal(1);

      const rejected = await adapter.callTool(client, "multiply", { a: "invalid", b: 7 });
      expect(rejected.isError).to.equal(true);
      expect(executions).to.equal(1);
    } finally {
      if (client) await adapter.close(client);
      await provider.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    }
  });
});
