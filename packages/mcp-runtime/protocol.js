import { z } from "zod";
import { CallToolResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/core";

const name = z.string().min(1).max(128);
const endpoint = z.object({ type: z.literal("http"), url: z.string().max(2048),
  headers: z.record(z.string(), z.string().max(16384)).optional() }).strict();
const operation = z.discriminatedUnion("method", [
  z.object({ method: z.literal("list"), cursor: z.string().max(4096).optional() }).strict(),
  z.object({ method: z.literal("call"), name, arguments: z.record(z.string(), z.unknown()) }).strict(),
]);

const enabledTools = z.array(z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/)).min(1).max(32);
const customHeaders = z.strictObject({ Authorization: z.string().regex(/^Bearer [!-~]{1,8192}$/).optional() });
const common = { owner: name, connection: name, operation };

export const gatewayRequest = z.discriminatedUnion("custom", [
  z.strictObject({ ...common, custom: z.literal(false), endpoint, enabledTools: enabledTools.optional() }),
  z.strictObject({ ...common, custom: z.literal(true), endpoint: endpoint.extend({ headers: customHeaders.optional() }), enabledTools }),
]).superRefine((request, ctx) => {
  if (request.custom && request.operation.method === "call" && !request.enabledTools.includes(request.operation.name)) {
    ctx.addIssue({ code: "custom", message: "Missing tool permission" });
  }
});

export function gatewaySchemas() {
  const schema = value => {
    const { $schema, ...result } = z.toJSONSchema(value, { io: "input", unrepresentable: "any" });
    return result;
  };
  return { request: schema(gatewayRequest), list: schema(ListToolsResultSchema), call: schema(CallToolResultSchema) };
}
