import { Client, StreamableHTTPClientTransport, SdkHttpError, UnauthorizedError } from "@modelcontextprotocol/client";
import { CallToolResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/core";
import { gatewayRequest } from "./protocol.js";
export { gatewayRequest, gatewaySchemas } from "./protocol.js";
import { scopedFetch } from "./egress.js";
export { scopedFetch, validateEndpoint, publicEndpointAllowed, verifyPublicHost, maxBytes } from "./egress.js";

export function isMcpUnauthorized(error) {
  return error instanceof UnauthorizedError || error instanceof SdkHttpError && error.status === 401;
}

export async function connectRemote(id, endpoint, privateOrigins = []) {
  if (endpoint.type !== "http") throw new Error("Remote MCP servers require Streamable HTTP (type: http)");
  const options = { fetch: scopedFetch(endpoint.url, privateOrigins), requestInit: { headers: endpoint.headers } };
  const url = new URL(endpoint.url);
  const transport = new StreamableHTTPClientTransport(url, options);
  const client = new Client({ name: "gaia-" + id, version: "1.0.0" }, { capabilities: {}, versionNegotiation: { mode: "auto" } });
  let timer;
  try {
    const started = client.connect(transport, { timeout: 12000 });
    await Promise.race([started, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("MCP session setup timed out")), 12000);
    })]);
    return {
      // Treat provider schemas as data. Do not compile provider-supplied output validators in GAIA.
      listTools: (params, options) => client.request({ method: "tools/list", params: params ?? {} }, ListToolsResultSchema, options),
      callTool: (params, options) => client.request({ method: "tools/call", params }, CallToolResultSchema, options),
      close: () => client.close(),
      closePersonalSession: () => closeRemote(client),
    };
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  } finally { clearTimeout(timer); }
}

async function closeRemote(client) {
  try {
    if (client.transport instanceof StreamableHTTPClientTransport) await client.transport.terminateSession();
  } finally {
    await client.close();
  }
}

export async function executeRemote(request, privateOrigins) {
  const { connection, endpoint, operation, custom, enabledTools } = gatewayRequest.parse(request);
  const client = await connectRemote(connection, endpoint, custom ? [] : privateOrigins);
  try {
    if (operation.method === "list") {
      const page = await client.listTools({ cursor: operation.cursor }, { timeout: 20000 });
      return custom ? { tools: page.tools.filter(tool => enabledTools.includes(tool.name)), nextCursor: page.nextCursor } : page;
    }
    return await client.callTool({ name: operation.name, arguments: operation.arguments }, { timeout: 20000 });
  } finally {
    await client.closePersonalSession().catch(() => undefined);
  }
}
