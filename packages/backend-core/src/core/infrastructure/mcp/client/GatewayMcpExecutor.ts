import { readFileSync } from "node:fs";
import { request } from "node:https";
import { CallToolResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/core";
import { UnauthorizedError } from "@modelcontextprotocol/client";
import { maxBytes, type McpOperations, type Operation, type RemoteEndpoint } from "@gaia-framework/mcp-runtime";
import type { ConfigService } from "@gaia-framework/config";

export class GatewayMcpExecutor {
  private readonly url: URL;
  private readonly tls;

  constructor(config: ConfigService) {
    this.url = new URL(config.getString("mcp.gateway.url"));
    if (this.url.protocol !== "https:" || this.url.username || this.url.password ||
      this.url.pathname !== "/" || this.url.search || this.url.hash) throw new Error("Invalid MCP gateway HTTPS origin");
    this.url.pathname = "/v1/execute";
    const pem = (name: string) => readFileSync(config.getString("mcp.gateway." + name));
    this.tls = { ca: pem("caFile"), cert: pem("certFile"), key: pem("keyFile"), minVersion: "TLSv1.3" as const };
  }

  session(owner: string, connection: string, endpoint: RemoteEndpoint, custom: boolean, enabledTools?: string[]): McpOperations {
    const execute = (operation: Operation) => this.execute({ owner, connection, endpoint, custom, enabledTools, operation });
    return {
      listTools: async params => ListToolsResultSchema.parse(await execute({ method: "list", cursor: params?.cursor })),
      callTool: async params => CallToolResultSchema.parse(await execute({ method: "call", name: params.name, arguments: params.arguments ?? {} })),
    };
  }

  private execute(input: unknown): Promise<unknown> {
    const body = JSON.stringify(input);
    if (Buffer.byteLength(body) > 262144) throw new Error("MCP request is too large");
    return new Promise((resolve, reject) => {
      const req = request(this.url, { ...this.tls, method: "POST", headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(65000) }, async res => {
        try {
          if (res.statusCode !== 200) {
            res.destroy();
            if (res.statusCode === 401) throw new UnauthorizedError("MCP credential rejected");
            throw new Error("MCP gateway declined the request");
          }
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of res) {
            size += chunk.length;
            if (size > maxBytes) throw new Error("MCP gateway response is too large");
            chunks.push(chunk);
          }
          resolve(JSON.parse(Buffer.concat(chunks).toString()));
        } catch (error) { reject(error); }
      });
      req.on("error", reject);
      req.end(body);
    });
  }
}
