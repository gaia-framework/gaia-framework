import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { copyFile, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const starterRoot = fileURLToPath(new URL("../..", import.meta.url));
// Allow the cold framework/provider import graph to load on Windows before the
// disposable starter can report readiness. Production startup is unchanged.
const startupTimeoutMs = process.platform === "win32" ? 180_000 : 45_000;
const testTimeoutMs = process.platform === "win32" ? 240_000 : 60_000;

test("standalone starter starts and shuts down with disposable resources", { timeout: testTimeoutMs }, async context => {
  const tempRoot = await realpath(tmpdir());
  const configDirectory = await mkdtemp(path.join(tempRoot, "gaia-starter-test-"));

  context.after(async () => {
    assert.equal(path.dirname(configDirectory), tempRoot);
    assert.ok(path.basename(configDirectory).startsWith("gaia-starter-test-"));

    await rm(configDirectory, { recursive: true, force: true });
  });

  // Copy only the template so personal config.local.yaml overrides cannot direct
  // this disposable test to retained services or storage.
  await copyFile(path.join(starterRoot, "config.yaml"), path.join(configDirectory, "config.yaml"));

  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });
  const publicPem = publicKey.export({ type: "spki", format: "pem" });
  const kid = "starter-test";
  const { stdout } = await run(process.execPath, [
    fileURLToPath(new URL("../fixtures/start-and-stop.ts", import.meta.url)),
  ], {
    cwd: starterRoot,
    timeout: startupTimeoutMs,
    env: {
      ...process.env,
      GAIA_FRAMEWORK_CONFIG_DIR: configDirectory,
      GAIA_ENV: "test",
      NODE_ENV: "test",
      PORT: "0",
      HOST: "127.0.0.1",
      DATABASE_TYPE: "sqlite",
      SQLITE_FILENAME: ":memory:",
      GAIA_AUTH_EMAIL_ENABLED: "true",
      INITIAL_OWNER_EMAIL: "owner@example.test",
      INITIAL_OWNER_PASSWORD: randomBytes(24).toString("hex"),
      MAINTENANCE_ENABLED: "false",
      TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
      AUTH_ACCESS_TOKEN_ACTIVE_KID: kid,
      AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64: Buffer.from(privatePem).toString("base64"),
      AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON: JSON.stringify({ [kid]: Buffer.from(publicPem).toString("base64") }),
      AUTH_REFRESH_TOKEN_HMAC_KEY: randomBytes(48).toString("base64url"),
      AUTH_CSRF_HMAC_KEY: randomBytes(48).toString("base64url"),
    },
  });

  assert.match(stdout, /Starter ready with managed shutdown handlers\./);
});
