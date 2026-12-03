import { PersonalMcpConnections } from "../../../../mcp/services/PersonalMcpConnections.js";
import type { ToolAvailabilityRequest } from "../../base/Tool.js";
import { userMcpFunctions } from "./userMcpFunctions.js";
import { personalMcpToolFunctions } from "./personalMcpToolFunctions.js";
import { inject, injectable, optional } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import CoreTypes from "../../../../di/types.js";
import { McpService } from "../../../../mcp/services/McpService.js";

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