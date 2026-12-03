import { expect } from "chai";
import { afterEach, describe, it } from "mocha";
import path from "node:path";
import { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { startGaiaBackend } from "../../../src/main.js";
import { prepareGaiaBackendHandle } from "../../../src/infrastructure/bootstrap/bootstrapGaiaBackend.js";
import { startGaiaServer } from "../../../src/infrastructure/bootstrap/gaiaBackendLifecycle.js";
import { GaiaServerHandle } from "../../../src/infrastructure/types/GaiaBackendOptions.js";
import { getActiveContainer } from "../../../src/infrastructure/runtime/runtimeContext.js";

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

interface StartupEnvSnapshot {
  GAIA_FRAMEWORK_CONFIG_DIR: string | undefined;
  GAIA_ENV: string | undefined;
  NODE_ENV: string | undefined;
  API_BASE_PATH: string | undefined;
  DATABASE_TYPE: string | undefined;
  SQLITE_FILENAME: string | undefined;
  INITIAL_OWNER_EMAIL: string | undefined;
  INITIAL_OWNER_PASSWORD: string | undefined;
  GAIA_AUTH_EMAIL_ENABLED: string | undefined;
  MAINTENANCE_ENABLED: string | undefined;
  PORT: string | undefined;
  HOST: string | undefined;
  TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: string | undefined;
}

function captureStartupEnv(): StartupEnvSnapshot {
  return {
    GAIA_FRAMEWORK_CONFIG_DIR: process.env.GAIA_FRAMEWORK_CONFIG_DIR,
    GAIA_ENV: process.env.GAIA_ENV,
    NODE_ENV: process.env.NODE_ENV,
    API_BASE_PATH: process.env.API_BASE_PATH,
    DATABASE_TYPE: process.env.DATABASE_TYPE,
    SQLITE_FILENAME: process.env.SQLITE_FILENAME,
    INITIAL_OWNER_EMAIL: process.env.INITIAL_OWNER_EMAIL,
    INITIAL_OWNER_PASSWORD: process.env.INITIAL_OWNER_PASSWORD,
    GAIA_AUTH_EMAIL_ENABLED: process.env.GAIA_AUTH_EMAIL_ENABLED,
    MAINTENANCE_ENABLED: process.env.MAINTENANCE_ENABLED,
    PORT: process.env.PORT,
    HOST: process.env.HOST,
    TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: process.env.TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY,
  };
}

function restoreStartupEnv(snapshot: StartupEnvSnapshot): void {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function configureStartupEnv(): void {
  process.env.GAIA_FRAMEWORK_CONFIG_DIR = packageRoot;
  process.env.GAIA_ENV = "test";
  delete process.env.API_BASE_PATH;
  process.env.DATABASE_TYPE = "sqlite";
  process.env.SQLITE_FILENAME = ":memory:";
  process.env.INITIAL_OWNER_EMAIL = "owner@example.test";
  process.env.INITIAL_OWNER_PASSWORD = "TestPassword123!";
  process.env.GAIA_AUTH_EMAIL_ENABLED = "true";
  process.env.MAINTENANCE_ENABLED = "false";
  process.env.PORT = "0";
  process.env.HOST = "127.0.0.1";
  process.env.TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY = 'ab'.repeat(32);
}

async function cleanupStartedBackend(handle?: GaiaServerHandle): Promise<void> {
  if (handle) {
    await handle.shutdown();
  }
}

function expectRuntimeContextToBeCleared(): void {
  expect(() => getActiveContainer()).to.throw(
    "GAIA runtime context has not been initialized. Initialize the backend runtime before accessing container-backed services.",
  );
}

describe("backend startup integration tests", () => {
  let startedBackend: GaiaServerHandle | undefined;
  let envSnapshot: StartupEnvSnapshot;

  afterEach(async () => {
    await cleanupStartedBackend(startedBackend);
    startedBackend = undefined;

    if (envSnapshot) {
      restoreStartupEnv(envSnapshot);
    }
  });

  it("starts the runtime entry contract, waits until it is listening, serves requests, and shuts down cleanly", async () => {
    envSnapshot = captureStartupEnv();
    configureStartupEnv();

    startedBackend = await startGaiaBackend();

    expect(startedBackend.server.listening).to.equal(true);

    const address = startedBackend.server.address();

    expect(address).to.not.be.null;
    expect(typeof address).to.not.equal("string");

    const socketAddress = address as AddressInfo;

    expect(socketAddress.port).to.be.greaterThan(0);
    expect(startedBackend.backend.context.configService.getString("apiBasePath")).to.equal("/api/v1");

    await request(`http://127.0.0.1:${socketAddress.port}`)
      .get("/health")
      .expect(200);

    await startedBackend.shutdown();
    await startedBackend.shutdown();

    expect(startedBackend.server.listening).to.equal(false);
    expectRuntimeContextToBeCleared();
    startedBackend = undefined;
  });

  it("starts the programmatic startup path without runtime process handlers and serves health checks", async () => {
    envSnapshot = captureStartupEnv();
    configureStartupEnv();

    startedBackend = await startGaiaServer(await prepareGaiaBackendHandle(), {
      registerProcessHandlers: false,
    });

    expect(startedBackend.server.listening).to.equal(true);

    const address = startedBackend.server.address();

    expect(address).to.not.be.null;
    expect(typeof address).to.not.equal("string");

    const socketAddress = address as AddressInfo;

    expect(socketAddress.port).to.be.greaterThan(0);
    expect(startedBackend.backend.context.configService.getString("apiBasePath")).to.equal("/api/v1");

    await request(`http://127.0.0.1:${socketAddress.port}`)
      .get("/health")
      .expect(200);
  });
});
