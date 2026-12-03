import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { executeRemote, gatewayRequest, publicEndpointAllowed, isMcpUnauthorized, maxBytes } from "@gaia-framework/mcp-runtime";

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error("Missing gateway setting " + name);
  return value;
}

const identity = required("MCP_GATEWAY_CLIENT_DNS");
const privateOrigins = (process.env.MCP_GATEWAY_PRIVATE_ORIGINS ?? "").split(",").filter(Boolean).map(value => new URL(value.trim()).origin);
const mode = process.env.MCP_USER_SERVER_MODE ?? "approved-origins";
if (!["approved-origins", "any-public-https"].includes(mode)) throw new Error("Invalid MCP_USER_SERVER_MODE");
const origins = mode === "approved-origins"
  ? (process.env.MCP_USER_SERVER_ORIGINS ?? "").split(",").map(value => value.trim()).filter(Boolean).map(value => new URL(value).origin)
  : [];
const userPolicy = { mode, origins };
const port = Number(process.env.PORT ?? 8443);
let active = 0;
const server = createServer({
  cert: readFileSync(required("MCP_GATEWAY_CERT_FILE")), key: readFileSync(required("MCP_GATEWAY_KEY_FILE")),
  ca: readFileSync(required("MCP_GATEWAY_CA_FILE")), minVersion: "TLSv1.3", requestCert: true, rejectUnauthorized: true,
  requestTimeout: 10000, headersTimeout: 8000, maxHeaderSize: 8192,
}, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json");
  const fail = status => { res.writeHead(status); res.end('{"error":"Gateway request declined"}'); };
  const peer = req.socket.getPeerX509Certificate();
  if (!peer?.checkHost(identity, { subject: "never", wildcards: false })) return fail(403);
  if (req.url !== "/v1/execute" || req.method !== "POST") return fail(404);
  if (req.headers["content-type"] !== "application/json") return fail(415);
  if (active >= 16) return fail(429);
  active++;
  try {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 262144) return fail(413);
      chunks.push(chunk);
    }
    let input;
    try { input = gatewayRequest.parse(JSON.parse(Buffer.concat(chunks).toString())); }
    catch { return fail(400); }
    if (input.custom && !publicEndpointAllowed(input.endpoint.url, userPolicy)) return fail(403);
    const result = JSON.stringify(await executeRemote(input, privateOrigins));
    if (Buffer.byteLength(result) > maxBytes) return fail(502);
    res.end(result);
  } catch (error) {
    fail(isMcpUnauthorized(error) ? 401 : 502);
  } finally {
    active--;
  }
});
server.maxConnections = 64;
server.listen(port, process.env.HOST ?? "0.0.0.0", () => console.info("MCP gateway listening on port", server.address().port));
