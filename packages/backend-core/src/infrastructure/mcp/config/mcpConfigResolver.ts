import fs from "node:fs";
import path from "node:path";

import * as yaml from "js-yaml";

import { ConfigService } from "@gaia-framework/config";
import { McpServer, McpServersConfig } from "../../../core/domain/models/mcp/index.js";
import { getActiveConfigService } from "../../runtime/runtimeContext.js";

export type LoadedGaiaMcpConfig = {
  path?: string;
  config?: McpServersConfig;
  error?: string;
};

export type ResolvedMcpServersConfig = {
  effective: McpServersConfig;
  local: LoadedGaiaMcpConfig;
};

export type DiscoveredMcpConfigPath = {
  path?: string;
  isExplicit: boolean;
};

const DEFAULT_LOCAL_CANDIDATES = [
  path.join(".gaia", "mcp.yaml"),
  path.join(".gaia", "mcp.yml"),
  path.join(".gaia", "mcp.json"),
];

function findUpFirstMatch(startDir: string, relativeFilePaths: string[]): string | undefined {
  let dir = path.resolve(startDir);

  for (;;) {
    for (const rel of relativeFilePaths) {
      const candidate = path.join(dir, rel);
      if (fs.existsSync(candidate)) return candidate;
    }

    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function resolveConfigPathFromConfigOrEnv(configService: ConfigService): string | undefined {
  const explicitEnv = process.env.GAIA_MCP_CONFIG_PATH?.trim();
  if (explicitEnv) return explicitEnv;

  const fromConfig = configService.getOptionalString("mcp.configPath")?.trim();
  if (fromConfig) return fromConfig;

  return undefined;
}

export function discoverGaiaMcpConfigPath(params?: {
  cwd?: string;
  localCandidates?: string[];
  configService?: ConfigService;
}): DiscoveredMcpConfigPath {
  const cwd = params?.cwd ?? process.cwd();
  const localCandidates = params?.localCandidates ?? DEFAULT_LOCAL_CANDIDATES;
  const configService = params?.configService ?? getActiveConfigService();

  const explicit = resolveConfigPathFromConfigOrEnv(configService);
  if (explicit) {
    const resolved = path.isAbsolute(explicit) ? explicit : path.resolve(cwd, explicit);
    return { path: resolved, isExplicit: true };
  }

  const found = findUpFirstMatch(cwd, localCandidates);
  return { path: found, isExplicit: false };
}

function interpolateString(input: string, configService: ConfigService): string {
  return input.replace(/\$\{(env|config):([^}]+)\}/g, (_match, kind, rawKey) => {
    const key = String(rawKey).trim();

    if (kind === "env") {
      return process.env[key] ?? "";
    }

    // kind === "config"
    const v = configService.getOptional<any>(key);
    if (v === undefined || v === null) return "";
    return typeof v === "string" ? v : String(v);
  });
}

function interpolateAny(value: any, configService: ConfigService): any {
  if (typeof value === "string") return interpolateString(value, configService);
  if (Array.isArray(value)) return value.map((entry) => interpolateAny(entry, configService));
  if (value && typeof value === "object") {
    const out: any = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = interpolateAny(v, configService);
    }
    return out;
  }
  return value;
}

function normalizeMcpServersConfig(parsed: any): McpServersConfig | undefined {
  if (!parsed || typeof parsed !== "object") return undefined;

  const cfg: McpServersConfig = {
    replaceDefaults: Boolean((parsed as any).replaceDefaults),
    servers: (parsed as any).servers ?? {},
  };

  if (!cfg.servers || typeof cfg.servers !== "object") return undefined;
  return cfg;
}

function parseMcpConfigFile(filePath: string, raw: string): { parsed?: any; error?: string } {
  const ext = path.extname(filePath).toLowerCase();

  try {
    if (ext === ".yml" || ext === ".yaml") {
      return { parsed: yaml.load(raw) };
    }

    // Default to JSON.
    return { parsed: JSON.parse(raw) };
  } catch (e: any) {
    return { error: e?.message ?? String(e) };
  }
}

export function loadGaiaMcpConfig(params?: {
  cwd?: string;
  localCandidates?: string[];
  configService?: ConfigService;
}): LoadedGaiaMcpConfig {
  const configService = params?.configService ?? getActiveConfigService();
  const discovered = discoverGaiaMcpConfigPath(params);
  const filePath = discovered.path;

  if (!filePath || !fs.existsSync(filePath)) {
    if (discovered.isExplicit && filePath) {
      return { path: filePath, error: `MCP config file not found at '${filePath}'` };
    }
    return { path: filePath };
  }

  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const { parsed, error } = parseMcpConfigFile(filePath, raw);

    if (error) {
      return {
        path: filePath,
        error: `Failed to load MCP config file: ${error}`,
      };
    }

    const interpolated = interpolateAny(parsed, configService);
    const cfg = normalizeMcpServersConfig(interpolated);

    if (!cfg) return { path: filePath };

    return { path: filePath, config: cfg };
  } catch (e: any) {
    // Keep startup resilient: invalid dev config should not crash the backend.
    return {
      path: filePath,
      error: `Failed to load MCP config file: ${e?.message ?? String(e)}`,
    };
  }
}

function mergeServers(
  base: Record<string, McpServer>,
  override: Record<string, McpServer>
): Record<string, McpServer> {
  const out: Record<string, McpServer> = { ...base };

  for (const [serverId, overrideServer] of Object.entries(override)) {
    const existing = out[serverId];

    if (!existing) {
      out[serverId] = overrideServer;
      continue;
    }

    const mergedEnv = {
      ...(existing as any).env,
      ...(overrideServer as any).env,
    };

    out[serverId] = {
      ...(existing as any),
      ...(overrideServer as any),
      ...(Object.keys(mergedEnv).length > 0 ? { env: mergedEnv } : {}),
    } as McpServer;
  }

  return out;
}

export function mergeMcpServersConfig(
  base: McpServersConfig,
  extra?: Partial<McpServersConfig>,
  configService: ConfigService = getActiveConfigService(),
): McpServersConfig {
  if (!extra?.servers) return base;

  // Run interpolation after merge to allow override strings to reference env/config.
  const merged = {
    servers: mergeServers(base.servers, extra.servers as any),
  } as McpServersConfig;

  return interpolateAny(merged, configService) as McpServersConfig;
}

/**
 * Resolves the effective MCP servers config using GAIA's precedence rules:
 *  1) Built-in defaults
 *  2) Local .gaia/mcp.{yaml|yml|json} (or explicit GAIA_MCP_CONFIG_PATH / mcp.configPath)
 *  3) Programmatic overrides (options.mcpServers)
 *
 * This is intended to be called from the composition root (bootstrap).
 */
export function resolveEffectiveMcpServersConfig(params: {
  defaults: McpServersConfig;
  options?: McpServersConfig;
  configService?: ConfigService;
}): ResolvedMcpServersConfig {
  const configService = params.configService ?? getActiveConfigService();
  let effective: McpServersConfig = params.defaults;

  const local = loadGaiaMcpConfig({ configService });

  if (local.config?.replaceDefaults) {
    effective = { servers: {} };
  }
  if (local.config?.servers && Object.keys(local.config.servers).length > 0) {
    effective = mergeMcpServersConfig(effective, local.config, configService);
  }

  if (params.options?.replaceDefaults) {
    effective = { servers: {} };
  }
  if (params.options?.servers && Object.keys(params.options.servers).length > 0) {
    effective = mergeMcpServersConfig(effective, params.options, configService);
  }

  return { effective, local };
}
