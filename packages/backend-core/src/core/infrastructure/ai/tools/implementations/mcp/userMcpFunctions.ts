import { z } from "zod";
import type { UserMcpServers } from "../../../../mcp/services/UserMcpServers.js";
import type { ToolFunctionSpec } from "../../base/ToolSpec.js";

const id = z.string().regex(/^[a-f0-9]{32}$/);
export function userMcpFunctions(servers: UserMcpServers): ToolFunctionSpec[] {
  return [{
    schema: { name: "user_mcp_connections", description: "List your personal MCP connection IDs and enabled tool names.",
      parameters: { type: "object", properties: {} } },
    handler: async (_, owner) => (await servers.list(owner, true)).map(({ id, label, tools }) => ({ id, label, tools })),
  }, {
    schema: { name: "user_mcp_list_tools", description: "Read the enabled tool schemas on your selected MCP connection.",
      parameters: { type: "object", required: ["id"], properties: { id: { type: "string" }, cursor: { type: "string" } } } },
    approval: {
      mode: "allow", preview: "exact", summary: "Send this pagination cursor to your personal MCP server",
      mandatoryWhen: args => typeof args === "object" && args !== null && "cursor" in args,
    },
    handler: (args, owner, _, context) => servers.run(owner, id.parse(args.id), undefined, {}, z.string().max(4096).optional().parse(args.cursor), context),
  }, {
    schema: { name: "user_mcp_call_tool", description: "Call an enabled tool on your selected personal MCP connection.",
      parameters: { type: "object", required: ["id", "name", "arguments"], properties: {
        id: { type: "string" }, name: { type: "string" }, arguments: { type: "object" },
      } } },
    approval: { mode: "always", mandatory: true, preview: "exact", summary: "Send these arguments to your personal MCP server" },
    handler: (args, owner, _, context) => servers.run(owner, id.parse(args.id), z.string().min(1).max(128).parse(args.name), z.record(z.string(), z.unknown()).parse(args.arguments), undefined, context),
  }];
}
