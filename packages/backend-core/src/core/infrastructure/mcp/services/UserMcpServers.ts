import { createHash } from "node:crypto";
import { inject, injectable } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import { publicEndpointAllowed, verifyPublicHost, validateEndpoint, type EndpointPolicy, type McpOperations } from "@gaia-framework/mcp-runtime";
import { SharedTypes } from "../../../../shared/di/types.js";
import { customServerFields, type CustomMcpInput } from "../../../../shared/interfaces/CustomMcpServer.js";
import type { OAuthTokenStore } from "../../../../shared/interfaces/OauthTokenStore.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import CoreTypes from "../../di/types.js";
import { McpClient } from "../client/McpClient.js";
import type { ToolExecutionContext } from "../../../domain/models/tools/ToolExecutionContext.js";
import { ToolExecutionFailure } from "../../ai/tools/executors/ToolExecutionFailure.js";
import { userEndpointProvider as provider } from "../../../../shared/integrations/personalMcpProviders.js";

@injectable()
export class UserMcpServers {
  private readonly active = new Map<string, number>();
  private activeTotal = 0;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(SharedTypes.OAuthTokenStore) private readonly tokens: OAuthTokenStore,
    @inject(CoreTypes.McpClient) private readonly mcp: McpClient,
  ) {}

  policy(): EndpointPolicy {
    if (!this.config.getOptionalBoolean("mcp.enabled") || !this.config.getOptionalBoolean("mcp.transports.remote.enabled") ||
      !this.config.getOptionalBoolean("mcp.userServers.enabled") || !/^[a-f0-9]{64}$/i.test(this.config.getOptional<string>("integrations.oauthTokenEncryptionKey") || "")) return { mode: "approved-origins", origins: [] };
    if (this.config.getOptional("mcp.userServers.mode") === "any-public-https") return { mode: "any-public-https", origins: [] };
    const list = this.config.getOptional<string>("mcp.userServers.origins") || "";
    return { mode: "approved-origins", origins: [...new Set(list.split(",").map(s => s.trim()).filter(Boolean).map(s => validateEndpoint(s).origin))] };
  }

  private allowed(endpoint: string) {
    return publicEndpointAllowed(endpoint, this.policy());
  }

  async save(userId: string, input: CustomMcpInput) {
    if (!this.allowed(input.url)) throw new AppError(403, "This MCP endpoint is outside the deployment’s public HTTPS policy.");
    const url = new URL(input.url).href;
    if (!customServerFields.shape.url.safeParse(url).success) throw new AppError(400, "The encoded MCP endpoint URL is too long.");
    try { await verifyPublicHost(url); }
    catch { throw new AppError(400, "The MCP endpoint must resolve to public network addresses."); }
    const id = createHash("sha256").update(url).digest("hex").slice(0, 32);
    await this.tokens.storeTokens(userId, provider, id, input.label, { accessToken: input.token,
      metadata: { label: input.label, url, tools: [...new Set(input.tools)] } }, true);
    return { id };
  }

  async list(userId: string, availableOnly = false) {
    const accounts = await this.tokens.getTokens(userId, provider);
    return accounts.flatMap(account => {
      const fields = customServerFields.safeParse(account.metadata);
      return fields.success && (!availableOnly || this.allowed(fields.data.url)) ? [{ ...fields.data, id: account.providerAccountId }] : [];
    });
  }

  async remove(userId: string, id: string) { await this.tokens.deleteTokens(userId, provider, id); }

  async workflowGrantIdentity(userId: string, id: string, toolName?: string): Promise<string> {
    const { account } = await this.selectedConnection(userId, id, toolName);
    return JSON.stringify([account.id, account.credentialVersion]);
  }

  private async selectedConnection(userId: string, id: string, name?: string) {
    const [account] = await this.tokens.getTokens(userId, provider, id);
    const fields = customServerFields.safeParse(account?.metadata);
    if (!account || !fields.success || !this.allowed(fields.data.url)) throw new AppError(404, "Unknown personal MCP endpoint.");
    if (name !== undefined && !fields.data.tools.includes(name)) throw new AppError(403, "This MCP tool is not enabled for your connection.");
    return { account, ...fields.data };
  }

  async run(userId: string, id: string, name?: string, args: Record<string, unknown> = {}, cursor?: string, context?: ToolExecutionContext) {
    const { account, url, tools } = await this.selectedConnection(userId, id, name);
    const count = this.active.get(userId) ?? 0;
    if (count >= 2 || this.activeTotal >= 16) throw new AppError(429, "Too many active personal MCP requests.");
    if (Buffer.byteLength(JSON.stringify(args)) > 240 * 1024) throw new AppError(413, "MCP arguments are too large.");
    const needsApproval = name !== undefined || cursor !== undefined;
    const authorize = needsApproval ? context?.authorizeDispatch : undefined;
    if (needsApproval && (!authorize || context?.userId !== userId)) {
      throw new ToolExecutionFailure("tool_approval_required", false, "not_executed", "Confirm this MCP request in GAIA.");
    }
    context?.abortSignal?.throwIfAborted();
    this.active.set(userId, count + 1);
    this.activeTotal++;
    const upstreamFailure = (): never => {
      context?.abortSignal?.throwIfAborted();
      throw new AppError(502, "The personal MCP endpoint could not complete this request.");
    };
    let client: McpOperations | undefined;
    try {
      client = await this.mcp.connect(id, { type: "http", enabled: true, url,
        headers: account.accessToken ? { Authorization: "Bearer " + account.accessToken } : undefined }, userId, tools).catch(upstreamFailure);
      context?.abortSignal?.throwIfAborted();
      if (authorize) await authorize();
      const current = await this.selectedConnection(userId, id, name);
      // Saving advances the credential version. Removing and re-adding creates a new row.
      if (current.account.id !== account.id || current.account.credentialVersion !== account.credentialVersion || current.url !== url) {
        throw new ToolExecutionFailure("mcp_connection_changed", false, "not_executed", "The MCP connection changed before dispatch.");
      }
      context?.abortSignal?.throwIfAborted();
      if (name !== undefined) return await client.callTool({ name, arguments: args }).catch(upstreamFailure);
      const page = await client.listTools({ cursor }).catch(upstreamFailure);
      return { tools: page.tools.filter(tool => tools.includes(tool.name)), nextCursor: page.nextCursor };
    } finally {
      if (client) await this.mcp.closePersonalSession(client).catch(() => undefined);
      this.activeTotal--;
      const remaining = this.active.get(userId)! - 1;
      if (remaining) this.active.set(userId, remaining);
      else this.active.delete(userId);
    }
  }
}
