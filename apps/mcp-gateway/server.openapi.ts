import { gatewaySchemas } from "@gaia-framework/mcp-runtime";

// Zod emits references relative to a standalone schema. OpenAPI resolves them from the document root.
function componentSchema(name: string, schema: Record<string, unknown>) {
  const root = "#/components/schemas/" + name;
  return JSON.parse(JSON.stringify(schema, (key, value) =>
    key === "$ref" && typeof value === "string" && (value === "#" || value.startsWith("#/"))
      ? root + value.slice(1) : value));
}

export function createGatewayDocument(version: string) {
  const schemas = gatewaySchemas();
  const components = Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, componentSchema(name, schema)]));
  const ref = (name: keyof typeof schemas) => ({ $ref: "#/components/schemas/" + name });
  const content = (schema: Record<string, unknown>, example: unknown) => ({ "application/json": { schema, example } });
  const errors = Object.fromEntries(Object.entries({
    400: "Invalid operation", 401: "Provider credential rejected", 403: "Service identity or user origin rejected",
    413: "Request exceeds 256 KiB", 415: "Expected JSON", 429: "Gateway is busy", 502: "Provider operation failed",
  }).map(([status, description]) => [status, { description, content: content({ type: "object", required: ["error"],
    properties: { error: { type: "string" } } }, { error: "Gateway request declined" }) }]));
  return {
    openapi: "3.1.1", info: { title: "GAIA MCP gateway", version, license: { name: "MIT", identifier: "MIT" } },
    servers: [{ url: "/", description: "Private gateway listener" }], tags: [{ name: "MCP", description: "Remote MCP tool execution" }],
    components: { schemas: components, securitySchemes: { backendIdentity: { type: "mutualTLS", description: "Dedicated GAIA backend certificate with the configured DNS SAN. TLS 1.3 required." } } },
    paths: { "/v1/execute": { post: { operationId: "executeMcpOperation", summary: "Run a scoped MCP tool operation", tags: ["MCP"],
      security: [{ backendIdentity: [] }], description: "GAIA asserts the owner and connection. Custom connections require enabledTools and a public HTTPS endpoint permitted by gateway policy. A custom call must name a tool in enabledTools. The optional Authorization header accepts a bearer credential.",
      requestBody: { required: true, content: content(ref("request"), { owner: "example-user", connection: "docs", custom: true, enabledTools: ["search"],
        endpoint: { type: "http", url: "https://docs.example/mcp" }, operation: { method: "list" } }) },
      responses: { 200: { description: "MCP tools/list or tools/call result", content: content({ anyOf: [ref("list"), ref("call")] }, { tools: [] }) }, ...errors },
    } } },
  };
}
