import { z } from "zod";
import type { PersonalMcpConnections } from "../../../../mcp/services/PersonalMcpConnections.js";
import type { ToolFunctionSpec } from "../../base/ToolSpec.js";

const call = z.object({ name: z.string().min(1), arguments: z.record(z.string(), z.unknown()) });
const page = z.object({ cursor: z.string().optional() });

export function personalMcpToolFunctions(connections: PersonalMcpConnections, id: string): ToolFunctionSpec[] {
  return [{
    schema: {
      name: `personal_mcp_list_${id}`, description: `List tools and argument schemas accessible to your connected ${id} account.`,
      parameters: { type: "object", properties: { cursor: { type: "string", description: "Cursor returned by a previous page." } } },
    },
    handler: (args, userId) => connections.withClient(userId, id, client => client.listTools(page.parse(args))),
  }, {
    schema: {
      name: `personal_mcp_call_${id}`, description: `Call a tool listed for your connected ${id} account using its argument schema.`,
      parameters: { type: "object", required: ["name", "arguments"], properties: {
        name: { type: "string" }, arguments: { type: "object", description: "Parameters from the selected tool's schema." },
      } },
    },
    handler: (args, userId) => connections.withClient(userId, id, client => client.callTool(call.parse(args))),
  }];
}
