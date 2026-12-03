// Run a command against a real gateway with disposable service identities.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setInterval } from "node:timers/promises";
import { fileURLToPath } from "node:url";

function executable(path) {
  if (!isAbsolute(path)) throw new Error("Supply an absolute executable path: " + path);
  return path;
}
const windows = process.platform === "win32";
const openssl = executable(process.env.OPENSSL ?? (windows ? "C:/Program Files/Git/usr/bin/openssl.exe" : "/usr/bin/openssl"));
const dockerCli = executable(process.env.DOCKER_CLI ?? (windows ? "C:/Program Files/Docker/Docker/resources/bin/docker.exe" : "/usr/bin/docker"));
const childCommand = process.argv[2] === "node" ? process.execPath : process.argv[2];
if (childCommand) executable(childCommand);
const dir = await mkdtemp(join(tmpdir(), "gaia-gateway-tls-"));
const path = name => join(dir, name);
function cert(...args) { execFileSync(openssl, args, { cwd: dir, stdio: "ignore" }); }
let gateway;
let container;
function docker(...args) { return execFileSync(dockerCli, args, { encoding: "utf8" }).trim(); }
try {
  cert("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=temporary-test-ca", "-keyout", "ca.key", "-out", "ca.pem");
  for (const [name, usage] of [["localhost", "serverAuth"], ["gaia-backend", "clientAuth"], ["other-client", "clientAuth"]]) {
    writeFileSync(path("extensions"), "subjectAltName=DNS:" + name + "\nextendedKeyUsage=" + usage);
    cert("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=" + name, "-keyout", name + ".key", "-out", name + ".csr");
    cert("x509", "-req", "-in", name + ".csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial",
      "-days", "1", "-extfile", "extensions", "-out", name + ".pem");
  }
  let port;
  if (process.env.MCP_TEST_GATEWAY_IMAGE) {
    const mounts = ["ca.pem", "localhost.pem", "localhost.key"].flatMap(file => ["--mount", "type=bind,source=" + path(file) + ",target=/tls/" + file + ",readonly"]);
    container = docker("run", "--rm", "-d", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
      "--pids-limit=64", "--memory=256m", "-p", "127.0.0.1::8443", ...mounts, "-e", "MCP_GATEWAY_CLIENT_DNS=gaia-backend",
      "-e", "MCP_GATEWAY_CA_FILE=/tls/ca.pem", "-e", "MCP_GATEWAY_CERT_FILE=/tls/localhost.pem",
      "-e", "MCP_GATEWAY_KEY_FILE=/tls/localhost.key", "-e", "MCP_USER_SERVER_MODE=" + (process.env.MCP_USER_SERVER_MODE ?? "approved-origins"),
      "-e", "MCP_USER_SERVER_ORIGINS=" + (process.env.MCP_USER_SERVER_ORIGINS ?? (process.env.MCP_USER_SERVER_MODE === "any-public-https" ? "" : "https://learn.microsoft.com")),
      process.env.MCP_TEST_GATEWAY_IMAGE);
    port = Number(docker("port", container, "8443/tcp").split(":").at(-1));
    for await (const id of setInterval(250, container, { signal: AbortSignal.timeout(15000) })) {
      if (docker("logs", id).includes("listening")) break;
    }
  } else {
    gateway = spawn(process.execPath, [fileURLToPath(new URL("../server.js", import.meta.url))], { env: {
      ...process.env, PORT: "0", HOST: "127.0.0.1", MCP_GATEWAY_CLIENT_DNS: "gaia-backend",
      MCP_GATEWAY_CA_FILE: path("ca.pem"), MCP_GATEWAY_CERT_FILE: path("localhost.pem"), MCP_GATEWAY_KEY_FILE: path("localhost.key"),
    }, stdio: ["ignore", "pipe", "inherit"] });
    const [ready] = await once(gateway.stdout, "data", { signal: AbortSignal.timeout(15000) });
    port = Number(/port (\d+)/.exec(String(ready))?.[1]);
  }
  assert(port);
  const url = "https://localhost:" + port;
  const ca = await readFile(path("ca.pem"));
  async function status(name, body = {}) {
    const identity = name ? { cert: await readFile(path(name + ".pem")), key: await readFile(path(name + ".key")) } : {};
    return new Promise((resolve, reject) => {
      const req = request(url + "/v1/execute", { ca, ...identity, family: 4, method: "POST", headers: { "content-type": "application/json" } },
        res => { res.resume(); resolve(res.statusCode); });
      req.on("error", reject); req.end(JSON.stringify(body));
    });
  }
  await assert.rejects(() => status(), /certificate required|reset|closed/i);
  assert.equal(await status("other-client"), 403);
  assert.equal(await status("gaia-backend"), 400);
  assert.equal(await status("gaia-backend", { owner: "test-user", connection: "private", custom: true, enabledTools: ["read"],
    endpoint: { type: "http", url: "https://127.0.0.1/mcp" }, operation: { method: "list" } }), 403);
  console.log("mTLS verified: missing certificate, wrong service SAN, and authenticated schema validation.");
  if (container && process.env.MCP_TEST_LEARN === "true") {
    assert.equal(await status("gaia-backend", { owner: "container-test", connection: "learn", custom: true, enabledTools: ["microsoft_docs_search"],
      endpoint: { type: "http", url: "https://learn.microsoft.com/api/mcp" }, operation: { method: "list" } }), 200);
    console.log("The read-only gateway container discovered Microsoft Learn tools over mTLS.");
  }
  if (childCommand) {
    const child = spawn(childCommand, process.argv.slice(3), { stdio: "inherit", env: { ...process.env,
      MCP_EXECUTION_MODE: "gateway", MCP_GATEWAY_URL: url, MCP_GATEWAY_CA_FILE: path("ca.pem"),
      MCP_GATEWAY_CERT_FILE: path("gaia-backend.pem"), MCP_GATEWAY_KEY_FILE: path("gaia-backend.key"),
    } });
    const [code] = await once(child, "exit"); assert.equal(code, 0);
  }
} finally {
  if (container) docker("stop", container);
  if (gateway?.exitCode === null && gateway.signalCode === null) { const stopped = once(gateway, "exit"); gateway.kill(); await stopped; }
  await rm(dir, { recursive: true, force: true });
}
