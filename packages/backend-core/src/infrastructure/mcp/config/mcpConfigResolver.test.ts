import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as yaml from "js-yaml";

import { expect } from "chai";
import sinon from "sinon";

import { ConfigService } from "@gaia-framework/config";
import type { McpServer, McpServersConfig } from "../../../core/domain/models/mcp/index.js";
import {
  discoverGaiaMcpConfigPath,
  loadGaiaMcpConfig,
  mergeMcpServersConfig,
  resolveEffectiveMcpServersConfig,
} from "./mcpConfigResolver.js";

function mkTmpDir(prefix = "gaia-mcp-config-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function ensureDir(p: string) {
  fs.mkdirSync(p, { recursive: true });
}

function writeFile(p: string, content: string) {
  ensureDir(path.dirname(p));
  fs.writeFileSync(p, content, "utf8");
}

function writeJson(p: string, obj: unknown) {
  writeFile(p, JSON.stringify(obj, null, 2));
}

function writeYaml(p: string, content: string) {
  writeFile(p, content);
}

function writeYamlObj(p: string, obj: unknown) {
  // Use noRefs to avoid anchors (&/*) which can be surprising in fixtures.
  // Use lineWidth=-1 to avoid wrapped lines in snapshot-like expectations.
  writeFile(p, yaml.dump(obj, { noRefs: true, lineWidth: -1 }));
}

function getRemoteUrl(server: McpServer): string | undefined {
  return server.type === "http" ? server.url : undefined;
}

describe("mcpConfigResolver", () => {
  const originalEnv = { ...process.env };
  const originalCwd = process.cwd();

  let sandbox: sinon.SinonSandbox;
  let configServiceStub: sinon.SinonStubbedInstance<ConfigService>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();

    configServiceStub = sandbox.createStubInstance(ConfigService);
    configServiceStub.getOptionalString.callsFake((key) => {
      if (key === "mcp.configPath") return undefined;
      return undefined;
    });
    configServiceStub.getOptional.callsFake((_key) => undefined);

    process.env = { ...originalEnv };
  });

  afterEach(() => {
    sandbox.restore();
    process.env = { ...originalEnv };
    process.chdir(originalCwd);
  });

  describe("discoverGaiaMcpConfigPath()", () => {
    it("prefers GAIA_MCP_CONFIG_PATH when set", () => {
      const root = mkTmpDir();
      process.chdir(root);

      process.env.GAIA_MCP_CONFIG_PATH = "configs/mcp.yaml";

      const discovered = discoverGaiaMcpConfigPath({ configService: configServiceStub });
      expect(discovered.isExplicit).to.equal(true);
      expect(discovered.path).to.equal(path.join(root, "configs", "mcp.yaml"));
    });

    it("prefers mcp.configPath when GAIA_MCP_CONFIG_PATH is not set", () => {
      const root = mkTmpDir();
      process.chdir(root);

      configServiceStub.getOptionalString.callsFake((key) => {
        if (key === "mcp.configPath") return "cfg/mcp.yml";
        return undefined;
      });

      const discovered = discoverGaiaMcpConfigPath({ configService: configServiceStub });
      expect(discovered.isExplicit).to.equal(true);
      expect(discovered.path).to.equal(path.join(root, "cfg", "mcp.yml"));
    });

    it("find-up prefers .gaia/mcp.yaml over .gaia/mcp.json when both exist", () => {
      const root = mkTmpDir();
      const repoRoot = path.join(root, "repo");
      const backendDir = path.join(repoRoot, "packages", "backend");
      ensureDir(backendDir);

      const yamlPath = path.join(repoRoot, ".gaia", "mcp.yaml");
      const jsonPath = path.join(repoRoot, ".gaia", "mcp.json");

      writeYamlObj(yamlPath, {
        servers: {
          a: {
            type: "http",
            enabled: true,
            url: "https://yaml.example",
          },
        },
      });
      writeJson(jsonPath, {
        servers: {
          a: { type: "http", enabled: true, url: "https://json.example" },
        },
      });

      process.chdir(backendDir);

      const discovered = discoverGaiaMcpConfigPath({ configService: configServiceStub });
      expect(discovered.isExplicit).to.equal(false);
      expect(discovered.path).to.equal(yamlPath);
    });
  });

  describe("loadGaiaMcpConfig()", () => {
    it("returns empty result when no explicit path and no .gaia config is found", () => {
      const tmp = mkTmpDir();
      process.chdir(tmp);

      const loaded = loadGaiaMcpConfig({ configService: configServiceStub });
      expect(loaded.path).to.be.undefined;
      expect(loaded.config).to.be.undefined;
      expect(loaded.error).to.be.undefined;
    });

    it("loads JSON when .gaia/mcp.json is present", () => {
      const root = mkTmpDir();
      const repoRoot = path.join(root, "repo");
      const backendDir = path.join(repoRoot, "packages", "backend");
      ensureDir(backendDir);

      const jsonPath = path.join(repoRoot, ".gaia", "mcp.json");
      writeJson(jsonPath, {
        servers: {
          "microsoft-learn": {
            type: "http",
            enabled: true,
            url: "https://learn.microsoft.com/api/mcp",
          },
        },
      });

      process.chdir(backendDir);

      const loaded = loadGaiaMcpConfig({ configService: configServiceStub });
      expect(loaded.error).to.be.undefined;
      expect(loaded.path).to.equal(jsonPath);

      const server = loaded.config!.servers["microsoft-learn"];
      expect(server.type).to.equal("http");
      expect(getRemoteUrl(server)).to.equal("https://learn.microsoft.com/api/mcp");
    });

    it("loads YAML when .gaia/mcp.yml is present", () => {
      const root = mkTmpDir();
      const repoRoot = path.join(root, "repo");
      const backendDir = path.join(repoRoot, "packages", "backend");
      ensureDir(backendDir);

      const yamlPath = path.join(repoRoot, ".gaia", "mcp.yml");
      writeYamlObj(yamlPath, {
        servers: {
          "microsoft-learn": {
            type: "http",
            enabled: true,
            url: "https://learn.microsoft.com/api/mcp",
          },
        },
      });

      process.chdir(backendDir);

      const loaded = loadGaiaMcpConfig({ configService: configServiceStub });
      expect(loaded.error).to.be.undefined;
      expect(loaded.path).to.equal(yamlPath);

      const server = loaded.config!.servers["microsoft-learn"];
      expect(server.type).to.equal("http");
      expect(getRemoteUrl(server)).to.equal("https://learn.microsoft.com/api/mcp");
    });

    it("prefers explicit GAIA_MCP_CONFIG_PATH over find-up", () => {
      const root = mkTmpDir();
      const repoRoot = path.join(root, "repo");
      const backendDir = path.join(repoRoot, "packages", "backend");
      ensureDir(backendDir);

      const findUpPath = path.join(repoRoot, ".gaia", "mcp.yaml");
      writeYamlObj(findUpPath, {
        servers: {
          findUp: {
            type: "http",
            enabled: true,
            url: "https://example.com/find-up",
          },
        },
      });

      const explicitPath = path.join(repoRoot, "custom", "mcp.json");
      writeJson(explicitPath, {
        servers: {
          explicit: { type: "http", enabled: true, url: "https://example.com/explicit" },
        },
      });

      process.chdir(backendDir);
      process.env.GAIA_MCP_CONFIG_PATH = path.relative(process.cwd(), explicitPath);

      const loaded = loadGaiaMcpConfig({ configService: configServiceStub });
      expect(loaded.error).to.be.undefined;
      expect(loaded.path).to.equal(path.resolve(process.cwd(), process.env.GAIA_MCP_CONFIG_PATH));
      expect(loaded.config?.servers).to.have.property("explicit");
      expect(loaded.config?.servers).to.not.have.property("findUp");
    });

    it("returns an error if an explicit path is configured but the file does not exist", () => {
      const tmp = mkTmpDir();
      process.chdir(tmp);

      process.env.GAIA_MCP_CONFIG_PATH = "does-not-exist.yaml";

      const loaded = loadGaiaMcpConfig({ configService: configServiceStub });
      expect(loaded.path).to.equal(path.resolve(tmp, "does-not-exist.yaml"));
      expect(loaded.error).to.match(/not found/i);
      expect(loaded.config).to.be.undefined;
    });

    it("interpolates ${env:VAR} templates inside YAML", () => {
      const tmp = mkTmpDir();
      process.chdir(tmp);

      process.env.GAIA_MCP_CONFIG_PATH = "mcp.yaml";
      process.env.TEST_MCP_URL = "https://example.com/mcp";

      writeYamlObj(path.join(tmp, "mcp.yaml"), {
        servers: {
          s1: {
            type: "http",
            enabled: true,
            url: "${env:TEST_MCP_URL}",
          },
        },
      });

      const loaded = loadGaiaMcpConfig({ configService: configServiceStub });
      expect(loaded.error).to.be.undefined;

      const s1 = loaded.config!.servers.s1;
      expect(s1.type).to.equal("http");
      expect(getRemoteUrl(s1)).to.equal("https://example.com/mcp");
    });

    it("interpolates ${config:key.path} templates inside JSON", () => {
      const tmp = mkTmpDir();
      process.chdir(tmp);

      process.env.GAIA_MCP_CONFIG_PATH = "mcp.json";

      configServiceStub.getOptional.callsFake((key) => {
        if (key === "mcp.env.githubPat") return "ghp_from_config";
        if (key === "num.value") return 123;
        return undefined;
      });

      writeJson(path.join(tmp, "mcp.json"), {
        servers: {
          github: {
            type: "stdio",
            enabled: false,
            env: {
              GITHUB_PERSONAL_ACCESS_TOKEN: "${config:mcp.env.githubPat}",
              NUM: "${config:num.value}",
              MISSING: "${config:does.not.exist}",
            },
          },
        },
      });

      const loaded = loadGaiaMcpConfig({ configService: configServiceStub });
      expect(loaded.error).to.be.undefined;

      const github = loaded.config!.servers.github;
      expect(github.type).to.equal("stdio");
      expect((github as any).env.GITHUB_PERSONAL_ACCESS_TOKEN).to.equal("ghp_from_config");
      expect((github as any).env.NUM).to.equal("123");
      expect((github as any).env.MISSING).to.equal("");
    });

    it("returns a non-fatal error when JSON is invalid", () => {
      const tmp = mkTmpDir();
      process.chdir(tmp);

      process.env.GAIA_MCP_CONFIG_PATH = "mcp.json";

      writeFile(
        path.join(tmp, "mcp.json"),
        `{
          // comment
          "servers": {
            "x": { "type": "http", "enabled": true, "url": "https://example.com" },
          }
        }`
      );

      const loaded = loadGaiaMcpConfig({ configService: configServiceStub });
      expect(loaded.config).to.be.undefined;
      expect(loaded.error).to.match(/Failed to load MCP config file/i);
    });

    it("returns a non-fatal error when YAML is invalid", () => {
      const tmp = mkTmpDir();
      process.chdir(tmp);

      process.env.GAIA_MCP_CONFIG_PATH = "mcp.yaml";

      // Bad indentation
      writeYaml(path.join(tmp, "mcp.yaml"), `servers:\n  x:\n   type: http\n    enabled: true\n`);

      const loaded = loadGaiaMcpConfig({ configService: configServiceStub });
      expect(loaded.config).to.be.undefined;
      expect(loaded.error).to.match(/Failed to load MCP config file/i);
    });

    it("keeps only the expected shape (replaceDefaults + servers)", () => {
      const tmp = mkTmpDir();
      process.chdir(tmp);

      process.env.GAIA_MCP_CONFIG_PATH = "mcp.yaml";

      writeYamlObj(path.join(tmp, "mcp.yaml"), {
        replaceDefaults: true,
        servers: {
          a: {
            type: "http",
            enabled: true,
            url: "https://example.com",
          },
        },
        extraTopLevel: { a: 1 },
      });

      const loaded = loadGaiaMcpConfig({ configService: configServiceStub });
      expect(loaded.error).to.be.undefined;
      expect(loaded.config?.replaceDefaults).to.equal(true);
      expect(loaded.config?.servers).to.have.property("a");
      expect((loaded.config as any).extraTopLevel).to.be.undefined;
    });
  });

  describe("mergeMcpServersConfig()", () => {
    it("merges servers by serverId and merges env objects; override wins; interpolation runs after merge", () => {
      const base: McpServersConfig = {
        servers: {
          s1: {
            type: "http",
            enabled: true,
            url: "https://base",
            env: { A: "1", KEEP: "y" },
          },
        },
      };

      process.env.A_OVERRIDE = "2";

      const extra: Partial<McpServersConfig> = {
        servers: {
          s1: {
            enabled: false,
            url: "https://override",
            env: { A: "${env:A_OVERRIDE}", B: "3" },
          } as any,
        },
      };

      const merged = mergeMcpServersConfig(base, extra, configServiceStub);

      const s1 = merged.servers.s1;
      expect(s1.enabled).to.equal(false);
      expect(s1.type).to.equal("http");
      expect(getRemoteUrl(s1)).to.equal("https://override");
      expect((s1 as any).env).to.deep.equal({ A: "2", KEEP: "y", B: "3" });
    });

    it("adds new servers when they don't exist in base", () => {
      const base: McpServersConfig = { servers: {} };
      const extra: Partial<McpServersConfig> = {
        servers: {
          s2: { type: "http", enabled: true, url: "https://new" },
        },
      };

      const merged = mergeMcpServersConfig(base, extra, configServiceStub);
      expect(merged.servers).to.have.property("s2");

      const s2 = merged.servers.s2;
      expect(s2.type).to.equal("http");
      expect(getRemoteUrl(s2)).to.equal("https://new");
    });
  });

  describe("resolveEffectiveMcpServersConfig()", () => {
    it("applies precedence: defaults -> local file -> programmatic options", () => {
      const root = mkTmpDir();
      const repoRoot = path.join(root, "repo");
      const backendDir = path.join(repoRoot, "packages", "backend");
      ensureDir(backendDir);

      const gaiaPath = path.join(repoRoot, ".gaia", "mcp.yaml");
      writeYamlObj(gaiaPath, {
        servers: {
          a: { enabled: false },
          localOnly: {
            type: "http",
            enabled: true,
            url: "https://local",
          },
        },
      });

      process.chdir(backendDir);

      const defaults: McpServersConfig = {
        servers: {
          a: { type: "http", enabled: true, url: "https://default" },
          defaultOnly: { type: "http", enabled: true, url: "https://default-only" },
        },
      };

      const options: McpServersConfig = {
        servers: {
          a: { type: "http", enabled: true, url: "https://options" },
          optionsOnly: { type: "http", enabled: true, url: "https://options-only" },
        },
      };

      const resolved = resolveEffectiveMcpServersConfig({ defaults, options, configService: configServiceStub });

      expect(resolved.local.error).to.be.undefined;
      expect(resolved.effective.servers).to.have.property("defaultOnly");
      expect(resolved.effective.servers).to.have.property("localOnly");
      expect(resolved.effective.servers).to.have.property("optionsOnly");

      const a = resolved.effective.servers.a;
      expect(a.type).to.equal("http");
      expect(a.enabled).to.equal(true);
      expect(getRemoteUrl(a)).to.equal("https://options");
    });

    it("supports replaceDefaults in local config (resets before merging local)", () => {
      const root = mkTmpDir();
      const repoRoot = path.join(root, "repo");
      const backendDir = path.join(repoRoot, "packages", "backend");
      ensureDir(backendDir);

      const gaiaPath = path.join(repoRoot, ".gaia", "mcp.yml");
      writeYamlObj(gaiaPath, {
        replaceDefaults: true,
        servers: {
          local: {
            type: "http",
            enabled: true,
            url: "https://local",
          },
        },
      });

      process.chdir(backendDir);

      const defaults: McpServersConfig = {
        servers: {
          defaultOnly: { type: "http", enabled: true, url: "https://default-only" },
        },
      };

      const resolved = resolveEffectiveMcpServersConfig({ defaults, configService: configServiceStub });

      expect(resolved.effective.servers).to.have.property("local");
      expect(resolved.effective.servers).to.not.have.property("defaultOnly");
    });

    it("supports replaceDefaults in options config (resets before merging options)", () => {
      const root = mkTmpDir();
      process.chdir(root);

      const defaults: McpServersConfig = {
        servers: {
          defaultOnly: { type: "http", enabled: true, url: "https://default-only" },
          keepMe: { type: "http", enabled: true, url: "https://keep" },
        },
      };

      const options: McpServersConfig = {
        replaceDefaults: true,
        servers: {
          opt: { type: "http", enabled: true, url: "https://opt" },
        },
      };

      const resolved = resolveEffectiveMcpServersConfig({ defaults, options, configService: configServiceStub });

      expect(resolved.effective.servers).to.have.property("opt");
      expect(resolved.effective.servers).to.not.have.property("defaultOnly");
      expect(resolved.effective.servers).to.not.have.property("keepMe");
    });

    it("does not throw if local config fails to parse; local.error is set and effective still resolves", () => {
      const root = mkTmpDir();
      const repoRoot = path.join(root, "repo");
      const backendDir = path.join(repoRoot, "packages", "backend");
      ensureDir(backendDir);

      const gaiaPath = path.join(repoRoot, ".gaia", "mcp.yaml");
      writeYaml(gaiaPath, `servers: [ this is not valid yaml`);

      process.chdir(backendDir);

      const defaults: McpServersConfig = {
        servers: {
          d: { type: "http", enabled: true, url: "https://default" },
        },
      };

      const resolved = resolveEffectiveMcpServersConfig({ defaults, configService: configServiceStub });
      expect(resolved.local.error).to.be.a("string");
      expect(resolved.effective.servers).to.have.property("d");
    });
  });
});
