import { expect } from "chai";
import { afterEach, describe, it } from "mocha";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareGaiaBackendHandle } from "../../../src/infrastructure/bootstrap/bootstrapGaiaBackend.js";
import { GaiaBackendHandle } from "../../../src/infrastructure/types/GaiaBackendOptions.js";
import { getActiveRuntimeContext } from "../../../src/infrastructure/runtime/runtimeContext.js";

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

interface BootstrapEnvSnapshot {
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
  TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: string | undefined;
}

function captureBootstrapEnv(): BootstrapEnvSnapshot {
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
    TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: process.env.TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY,
  };
}

function restoreBootstrapEnv(snapshot: BootstrapEnvSnapshot): void {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

async function cleanupPreparedBackend(context?: GaiaBackendHandle): Promise<void> {
  if (context) {
    await context.shutdown();
  }
}

describe("prepareGaiaBackendHandle bootstrap integration tests", () => {
  let preparedBackend: GaiaBackendHandle | undefined;
  let envSnapshot: BootstrapEnvSnapshot;

  afterEach(async () => {
    await cleanupPreparedBackend(preparedBackend);
    preparedBackend = undefined;

    if (envSnapshot) {
      restoreBootstrapEnv(envSnapshot);
    }
  });

  it("prepares the backend successfully with the package config.test.yaml", async () => {
    envSnapshot = captureBootstrapEnv();
    process.env.GAIA_FRAMEWORK_CONFIG_DIR = packageRoot;
    process.env.GAIA_ENV = "test";
    delete process.env.API_BASE_PATH;
    process.env.DATABASE_TYPE = "sqlite";
    process.env.SQLITE_FILENAME = ":memory:";
    process.env.INITIAL_OWNER_EMAIL = "owner@example.test";
    process.env.INITIAL_OWNER_PASSWORD = "TestPassword123!";
    process.env.GAIA_AUTH_EMAIL_ENABLED = "true";
    process.env.MAINTENANCE_ENABLED = "false";
    process.env.TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY = 'ab'.repeat(32);

    preparedBackend = await prepareGaiaBackendHandle();

    expect(preparedBackend.context.app).to.not.be.undefined;
    expect(preparedBackend.context.configService.getString("nodeEnv")).to.equal(process.env.NODE_ENV ?? "test");
    expect(preparedBackend.context.configService.getString("apiBasePath")).to.equal("/api/v1");
    expect(preparedBackend.context.configService.getString("database.type")).to.equal("sqlite");
    expect(preparedBackend.context.workerHosts ?? []).to.be.an("array");
  }).timeout(10_000);

  it("cleans connected runtime resources when later initialization fails", async () => {
    envSnapshot = captureBootstrapEnv();
    process.env.GAIA_FRAMEWORK_CONFIG_DIR = packageRoot;
    process.env.GAIA_ENV = "test";
    process.env.DATABASE_TYPE = "sqlite";
    process.env.SQLITE_FILENAME = ":memory:";
    process.env.INITIAL_OWNER_EMAIL = "owner@example.test";
    process.env.INITIAL_OWNER_PASSWORD = "TestPassword123!";
    process.env.GAIA_AUTH_EMAIL_ENABLED = "true";
    process.env.MAINTENANCE_ENABLED = "false";
    process.env.TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY = 'ab'.repeat(32);

    let failure: unknown;
    try {
      await prepareGaiaBackendHandle({ tools: [Object.freeze({}) as never] });
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.equal("Unknown tool spec type");
    expect(() => getActiveRuntimeContext()).to.throw("has not been initialized");

    preparedBackend = await prepareGaiaBackendHandle();
    expect(preparedBackend.context.app).to.not.be.undefined;
  }).timeout(10_000);
});
