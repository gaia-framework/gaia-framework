import { inject, injectable, optional } from "inversify";
import CoreTypes from "../../di/types.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { McpServer, McpServersConfig } from "../../../domain/models/mcp/index.js";
import { ConfigService } from "@gaia-framework/config";
import type { McpSession } from "../client/McpClient.js";
import { McpClient } from "../client/McpClient.js";

import { PersonalMcpConnections } from './PersonalMcpConnections.js';

export type CachedTool = {
  serverId: string;
  toolName: string; // original MCP tool name
  functionName: string; // namespaced function name exposed to the LLM/tool system (e.g. "mcp_github__search_issues")
  tool: any;
};

@injectable()
export class McpService {
  private readonly clients: Map<string, McpSession> = new Map();
  private toolRegistry: Map<string, CachedTool> = new Map();
  private readonly refreshIntervalMs = 3600 * 1000; // 1 hour
  private refreshTimer?: NodeJS.Timeout;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.McpClient) private readonly mcpClient: McpClient,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(PersonalMcpConnections) @optional() private readonly personal?: PersonalMcpConnections,
  ) { }

  private toSafeIdentifier(input: string): string {
    const cleaned = input
      .replace(/[^a-zA-Z0-9_]/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_+|_+$/g, "");

    if (!cleaned) return "tool";
    if (/^[0-9]/.test(cleaned)) return `_${cleaned}`;
    return cleaned;
  }

  private toMcpFunctionName(serverName: string, toolName: string): string {
    const s = this.toSafeIdentifier(serverName);
    const t = this.toSafeIdentifier(toolName);
    return `mcp_${s}__${t}`;
  }

  async connectToAllServers(serversConfig: McpServersConfig): Promise<void> {
    this.personal?.clear();
    const entries = Object.entries(serversConfig.servers);

    if (entries.length === 0) {
      this.logger.warn("[MCP] No MCP servers configured.");
      return;
    }

    for (const [name, server] of entries) {
      if (!server.enabled) {
        this.logger.warn(`[MCP] Skipping disabled MCP server: ${name}`);
        continue;
      }

      if (server.type !== "http" && server.type !== "stdio") {
        this.logger.warn(`[MCP] Unsupported transport for ${name}. Configure the provider’s Streamable HTTP endpoint with type http.`);
        continue;
      }

      if (!this.transportEnabled(server)) {
        this.logger.warn(`[MCP] Transport disabled for server: ${name}`);
        continue;
      }

      try {
        if ("authorization" in server) {
          this.registerPersonalServer(name, server);
          continue;
        }
        this.logger.info(`[MCP] Connecting to MCP server: ${name}`);
        const client = await this.mcpClient.connect(name, server);
        this.clients.set(name, client);
      } catch {
        this.logger.error(`[MCP] Failed to connect to ${name}`);
      }
    }

    await this.refreshToolsSafe();
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.refreshTimer = setInterval(() => void this.refreshToolsSafe(), this.refreshIntervalMs);
    this.refreshTimer.unref?.();
  }

  private registerPersonalServer(name: string, server: McpServer) {
    if (!this.personal) throw new Error("Personal MCP connections unavailable");
    const key = this.configService.getOptional<string>("integrations.oauthTokenEncryptionKey");
    if (!key || !/^[0-9a-f]{64}$/i.test(key)) {
      throw new Error("Personal MCP connections require a 32-byte hex integrations.oauthTokenEncryptionKey");
    }
    this.personal.register(name, server);
  }

  private transportEnabled(server: McpServer): boolean {
    if (server.type === "stdio") {
      return this.configService.getBoolean("mcp.transports.stdio.enabled");
    }
    return this.configService.getBoolean("mcp.transports.remote.enabled");
  }

  async refreshTools(): Promise<void> {
    const nextRegistry = new Map<string, CachedTool>();

    for (const [serverId, client] of this.clients.entries()) {
      try {
        const toolsResult = await this.mcpClient.listTools(client);

        for (const tool of toolsResult.tools) {
          const functionName = this.toMcpFunctionName(serverId, tool.name);

          nextRegistry.set(functionName, {
            serverId,
            toolName: tool.name,
            functionName,
            tool,
          });
        }
      } catch {
        this.logger.error(`[MCP] Failed to list tools for server '${serverId}'`);
        continue;
      }
    }

    this.toolRegistry = nextRegistry;
    this.logger.info(`[MCP] Tool registry refreshed with ${this.toolRegistry.size} tools.`);
  }

  private async refreshToolsSafe(): Promise<void> {
    try {
      await this.refreshTools();
    } catch (error) {
      this.logger.error("[MCP] Tool refresh failed", {
        category: error instanceof Error ? error.name : "unknown_error",
      });
    }
  }

  getCachedTools(): CachedTool[] {
    return Array.from(this.toolRegistry.values());
  }

  getCachedToolByName(functionName: string): CachedTool | undefined {
    return this.toolRegistry.get(functionName);
  }

  async executeTool(functionName: string, toolArguments: any, userId?: string): Promise<string> {
    const cached = this.toolRegistry.get(functionName);
    if (!cached) throw new Error(`Tool '${functionName}' not found.`);

    const client = this.clients.get(cached.serverId);
    if (!client) throw new Error(`Client for server '${cached.serverId}' not found.`);

    this.logger.info(
      `[MCP] Executing tool '${cached.toolName}' (fn='${functionName}') on '${cached.serverId}'`
    );

    try {
      const result = await this.mcpClient.callTool(client, cached.toolName, toolArguments, userId);

      return (result.content as any[])
        .filter(c => c.type === "text")
        .map(c => c.text)
        .join("\n");
    } catch {
      this.logger.error(`[MCP] Error executing tool '${functionName}'`);
      throw new Error("The MCP server could not complete this request.");
    }
  }

  async shutdownClients(): Promise<void> {
    this.logger.info("[MCP] Shutting down all MCP clients...");

    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = undefined;
    }

    await Promise.allSettled(Array.from(this.clients.values(), client => this.mcpClient.close(client)));
    this.personal?.clear();
    this.clients.clear();
    this.toolRegistry.clear();

    this.logger.info("[MCP] All MCP clients shut down.");
  }
}
