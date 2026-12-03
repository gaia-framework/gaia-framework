import { inject, injectable, optional } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { connectRemote, type McpOperations } from "@gaia-framework/mcp-runtime";
import type { McpServer } from "../../../domain/models/mcp/index.js";
import CoreTypes from "../../di/types.js";
import { GatewayMcpExecutor } from "./GatewayMcpExecutor.js";

export interface McpSession extends McpOperations {
  close?(): Promise<void>;
  closePersonalSession?(): Promise<void>;
  forOwner?(userId: string): McpOperations;
}

@injectable()
export class McpClient {
  private gateway?: GatewayMcpExecutor;

  constructor(@inject(CoreTypes.ConfigService) @optional() private readonly config?: ConfigService) {}

  privateOrigins() {
    return (this.config?.getOptional<string>("mcp.privateOrigins") || "").split(",").filter(Boolean).map(value => new URL(value.trim()).origin);
  }

  async connect(id: string, server: McpServer, owner = "deployment", enabledTools?: string[]): Promise<McpSession> {
    const custom = enabledTools !== undefined;
    const gateway = this.config?.getOptional<string>("mcp.executionMode") === "gateway";
    if (server.type === "stdio") {
      if (gateway || custom) throw new Error("Local processes require an in-process operator configuration");
      const client = new Client({ name: "gaia-" + id, version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
      try {
        await client.connect(new StdioClientTransport({ command: server.command, args: server.args, env: server.env, stderr: "pipe" }));
        return client;
      } catch (error) {
        await client.close().catch(() => undefined);
        throw error;
      }
    }
    if (server.type !== "http") throw new Error("Remote MCP servers require a Streamable HTTP endpoint");
    if (!gateway) return connectRemote(id, server, custom ? [] : this.privateOrigins());
    this.gateway ??= new GatewayMcpExecutor(this.config!);
    const endpoint = { type: server.type, url: server.url, headers: server.headers };
    const forOwner = (actor: string) => this.gateway!.session(actor, id, endpoint, custom, enabledTools);
    return { ...forOwner(owner), forOwner };
  }

  listTools(client: McpSession) { return client.listTools(); }

  callTool(client: McpSession, name: string, args: Record<string, unknown>, userId?: string) {
    const session = userId && client.forOwner ? client.forOwner(userId) : client;
    return session.callTool({ name, arguments: args });
  }

  async closePersonalSession(client: McpSession) {
    if (client.closePersonalSession) await client.closePersonalSession();
    else await client.close?.();
  }

  async close(client: McpSession) {
    await client.close?.();
  }
}
