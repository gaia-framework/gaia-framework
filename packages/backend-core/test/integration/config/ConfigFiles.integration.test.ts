import { expect } from "chai";
import { afterEach, describe, it } from "mocha";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createConfigFromFiles as readPackagedConfig } from "@gaia-framework/config";
import { createConfigServiceFromFiles, loadConfigObjectFromFiles } from "../../../src/config/config.js";

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const invalidWebauthnConfigDir = path.resolve(
  packageRoot,
  "test/fixtures/config/invalid-webauthn-origins",
);
const malformedYamlConfigFile = path.resolve(
  packageRoot,
  "test/fixtures/config/malformed-yaml/config.test.yaml",
);

describe("Config file integration tests", () => {
  let envSnapshot: {
    API_BASE_PATH: string | undefined;
    DATABASE_TYPE: string | undefined;
  };

  afterEach(() => {
    if (envSnapshot.API_BASE_PATH === undefined) {
      delete process.env.API_BASE_PATH;
    } else {
      process.env.API_BASE_PATH = envSnapshot.API_BASE_PATH;
    }

    if (envSnapshot.DATABASE_TYPE === undefined) {
      delete process.env.DATABASE_TYPE;
    } else {
      process.env.DATABASE_TYPE = envSnapshot.DATABASE_TYPE;
    }
  });

  it("loads the package config.test.yaml for the test environment", () => {
    envSnapshot = {
      API_BASE_PATH: process.env.API_BASE_PATH,
      DATABASE_TYPE: process.env.DATABASE_TYPE,
    };

    delete process.env.API_BASE_PATH;
    delete process.env.DATABASE_TYPE;

    const config = loadConfigObjectFromFiles({
      basePath: packageRoot,
      envName: "test",
      argv: [],
    });

    expect(config.apiBasePath).to.equal("/api/v1");
    expect(config.database?.type).to.equal("sqlite");
  });

  it("applies env overrides on top of config.test.yaml when building the config service", () => {
    envSnapshot = {
      API_BASE_PATH: process.env.API_BASE_PATH,
      DATABASE_TYPE: process.env.DATABASE_TYPE,
    };

    process.env.API_BASE_PATH = "/api/integration";

    const configService = createConfigServiceFromFiles({
      basePath: packageRoot,
      envName: "test",
      argv: [],
    });

    expect(configService.getString("apiBasePath")).to.equal("/api/integration");
  });

  it("rejects an invalid config fixture when the real config pipeline reaches schema validation", () => {
    envSnapshot = {
      API_BASE_PATH: process.env.API_BASE_PATH,
      DATABASE_TYPE: process.env.DATABASE_TYPE,
    };

    expect(() => loadConfigObjectFromFiles({
      basePath: invalidWebauthnConfigDir,
      envName: "test",
      argv: [],
    })).to.throw("Invalid configuration. See above for details.");
  });

  it("surfaces malformed YAML load failures with the config file path", () => {
    envSnapshot = {
      API_BASE_PATH: process.env.API_BASE_PATH,
      DATABASE_TYPE: process.env.DATABASE_TYPE,
    };

    expect(() => loadConfigObjectFromFiles({
      basePath: path.dirname(malformedYamlConfigFile),
      envName: "test",
      argv: [],
    })).to.throw(`Failed to load config file ${malformedYamlConfigFile}:`);
  });
});

describe("Packaged backend public origins", () => {
  for (const deployed of [false, true]) {
    it(deployed ? "honors the operator's API and frontend origins" : "keeps unconfigured login and account links on localhost", () => {
      const api = deployed ? "https://api.example.test" : "http://localhost:3001";
      const web = deployed ? "https://chat.example.test" : "http://localhost:3000";
      const rp = new URL(web).hostname;
      const env = deployed ? {
        API_BASE_URL: api, FRONTEND_BASE_URL: web, FRONTEND_ALLOWED_URLS: web,
        ALLOWED_ORIGINS: web, WEBAUTHN_RP_ID: rp, WEBAUTHN_ORIGIN_PRIMARY: web,
        AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY: web,
      } : {};
      // Load only the distributed template, even in a checkout with local secrets and overrides.
      const directory = path.resolve(packageRoot, "../../apps/backend");
      const config = readPackagedConfig({ basePath: directory, fileBaseName: "isolated-origin-test",
        argv: ["--config", path.join(directory, "config.yaml")], env, inheritProcessEnv: false });
      expect(config.getString("apiBaseUrl") + config.getString("apiBasePath")).to.equal(api + "/api/v1");
      expect(config.getString("frontendBaseUrl")).to.equal(web);
      expect(config.getString("allowedOrigins")).to.equal(web);
      expect(config.getString("frontendAllowedUrls")).to.equal(web);
      expect(config.getString("auth.webauthn.rpId")).to.equal(rp);
      expect(config.getStringArray("auth.webauthn.origins")).to.deep.equal([web]);
      expect(config.getStringArray("auth.clients.web.allowedOrigins")).to.deep.equal([web]);
    });
  }
});
