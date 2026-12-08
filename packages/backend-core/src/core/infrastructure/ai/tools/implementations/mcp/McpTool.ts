import { PersonalMcpConnections } from "../../../../mcp/services/PersonalMcpConnections.js";
import type { ToolAvailabilityRequest } from "../../base/Tool.js";
import { userMcpFunctions } from "./userMcpFunctions.js";
import { personalMcpToolFunctions } from "./personalMcpToolFunctions.js";
import { inject, injectable, optional } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import CoreTypes from "../../../../di/types.js";
import { McpService } from "../../../../mcp/services/McpService.js";
import { AppError } from '../../../../../../shared/types/errorTypes.js';

@injectable()
export class McpTool extends BaseTool {
  id: string = "mcp";
  description: string = "MCP tool";

  constructor(
    @inject(CoreTypes.McpService) private readonly mcpService: McpService,
    @inject(PersonalMcpConnections) @optional() private readonly personal?: PersonalMcpConnections,
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    const shared = this.mcpService.getCachedTools().map(({ tool, functionName }) => ({
      schema: {
        name: functionName,
        description: tool.description ?? "",
        parameters: tool.inputSchema as any,
      },
      handler: (args: any, userId: string) => this.mcpService.executeTool(functionName, args, userId),
    }));
    const personal = this.personal;
    const custom = personal?.custom;
    const policy = custom?.policy();
    const userTools = custom && (policy?.mode === "any-public-https" || policy?.origins.length) ? userMcpFunctions(custom) : [];
    return personal ? [...shared, ...userTools, ...personal.ids().flatMap(id => personalMcpToolFunctions(personal, id))] : shared;
  }

  workflowAccountSource(name: string) {
    return ['user_mcp_call_tool', 'user_mcp_list_tools'].includes(name) ? 'mcp-connection' as const : undefined;
  }

  async resolveWorkflowAccount(functionName: string, userId: string, connectionId: string) {
    if (functionName !== 'user_mcp_call_tool' && functionName !== 'user_mcp_list_tools') return undefined;
    const grants = await this.personal?.custom?.list(userId, true);
    const grant = grants?.find(candidate => candidate.id === connectionId);
    return grant ? { argument: 'id', id: grant.id } : undefined;
  }

  async workflowGrantIdentity(functionName: string, userId: string, args: Record<string, unknown>) {
    if (functionName !== 'user_mcp_call_tool' && functionName !== 'user_mcp_list_tools') return undefined;
    if (!this.personal?.custom || typeof args.id !== 'string')
      throw new AppError(422, 'The selected MCP connection is unavailable.');
    const toolName = functionName === 'user_mcp_call_tool' && typeof args.name === 'string' ? args.name : undefined;
    return this.personal.custom.workflowGrantIdentity(userId, args.id, toolName);
  }

  async isAvailableForUser(name: string, userId: string, request?: ToolAvailabilityRequest) {
    if (name.startsWith("user_mcp_")) {
      const custom = this.personal?.custom;
      if (!custom) return false;
      const read = () => custom.list(userId, true);
      return (request ? await request.snapshot(custom, read) : await read()).length > 0;
    }
    if (!name.startsWith("personal_mcp_")) return true;
    const personal = this.personal;
    if (!personal) return false;
    const read = () => personal.list(userId);
    const servers = request ? await request.snapshot(personal, read) : await read();
    return servers.some(({ id, connected }) => connected && (name === `personal_mcp_list_${id}` || name === `personal_mcp_call_${id}`));
  }
}
