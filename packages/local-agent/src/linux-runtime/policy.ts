import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_MAXIMUM_COMMAND_LENGTH,
  DEFAULT_MAXIMUM_OUTPUT_BYTES,
  DEFAULT_SHELL_TIMEOUT_MS,
  resolveShellExecutionPolicy,
} from "@gaia-framework/action-executor-core";
import type { LinuxAgentPolicy, LinuxAgentExecutionIdentity } from "./types.js";

const INSTANCE_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const POLICY_KEYS = new Set([
  "version",
  "profile",
  "executionIdentity",
  "expectedUid",
  "allowedRoots",
  "workingDirectory",
  "permissions",
  "shell",
  "display",
]);
const PERMISSION_KEYS = new Set(["read", "write", "shell", "gui"]);
const SHELL_KEYS = new Set([
  "executable",
  "timeoutMs",
  "maximumCommandLength",
  "maximumOutputBytes",
  "environmentAllowlist",
]);
const DISPLAY_KEYS = new Set(["backend"]);
const EXECUTION_IDENTITIES = new Set<LinuxAgentExecutionIdentity>([
  "desktop_user",
  "dedicated_user",
  "privileged",
]);

export function parseLinuxAgentPolicy(input: unknown): LinuxAgentPolicy {
  const value = requireRecord(input, "Linux agent policy");
  rejectUnknownKeys(value, POLICY_KEYS, "Linux agent policy");
  if (value.version !== 1) throw new Error("Linux agent policy version must be 1");

  const executionIdentity = requireExecutionIdentity(value.executionIdentity);
  const expectedUid = optionalUid(value.expectedUid);
  if (executionIdentity === "dedicated_user" && expectedUid === undefined) {
    throw new Error("dedicated_user requires expectedUid");
  }
  if (executionIdentity !== "dedicated_user" && expectedUid !== undefined) {
    throw new Error("expectedUid is valid only for dedicated_user");
  }

  const allowedRoots = normalizeAllowedRoots(value.allowedRoots);
  const workingDirectory = requireAbsolutePath(value.workingDirectory, "workingDirectory");
  if (!isUnrestricted(allowedRoots) && !allowedRoots.some(root => isInsideRoot(workingDirectory, root))) {
    throw new Error("workingDirectory must be inside one of allowedRoots");
  }

  const permissionsValue = requireRecord(value.permissions, "permissions");
  rejectUnknownKeys(permissionsValue, PERMISSION_KEYS, "permissions");
  const permissions = {
    read: requireBoolean(permissionsValue.read, "permissions.read"),
    write: requireBoolean(permissionsValue.write, "permissions.write"),
    shell: requireBoolean(permissionsValue.shell, "permissions.shell"),
    gui: requireBoolean(permissionsValue.gui, "permissions.gui"),
  };

  const shell = value.shell === undefined ? undefined : parseShell(value.shell);
  const display = value.display === undefined ? undefined : parseDisplay(value.display);
  const profile = optionalBoundedString(value.profile, "profile", 100);

  return {
    version: 1,
    ...(profile ? { profile } : {}),
    executionIdentity,
    ...(expectedUid === undefined ? {} : { expectedUid }),
    allowedRoots,
    workingDirectory,
    permissions,
    ...(shell ? { shell } : {}),
    ...(display ? { display } : {}),
  };
}

export function loadLinuxAgentPolicy(options: {
  instance?: string;
  configPath?: string;
  env?: NodeJS.ProcessEnv;
  homeDirectory?: string;
  systemConfigDirectory?: string;
} = {}): { policy: LinuxAgentPolicy; configPath: string } {
  const instance = validateLinuxAgentInstance(options.instance ?? "default");
  const env = options.env ?? process.env;
  const explicitPath = options.configPath ?? env.GAIA_LINUX_AGENT_CONFIG;
  const home = options.homeDirectory ?? os.homedir();
  const candidates = explicitPath
    ? [path.resolve(explicitPath)]
    : [
      path.join(home, ".gaia", "linux-agent", `${instance}.json`),
      path.join(home, ".config", "gaia", "linux-agent", `${instance}.json`),
      path.join(options.systemConfigDirectory ?? "/etc/gaia/linux-agent", `${instance}.json`),
    ];
  const configPath = candidates.find(candidate => fs.existsSync(candidate));
  if (!configPath) {
    throw new Error(`Linux agent policy was not found for instance ${instance}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (error) {
    throw new Error(`Linux agent policy could not be read: ${safeErrorMessage(error)}`);
  }
  return { policy: parseLinuxAgentPolicy(parsed), configPath };
}

export function validateLinuxAgentInstance(instance: string): string {
  if (!INSTANCE_PATTERN.test(instance)) {
    throw new Error("Linux agent instance must be a filename-safe identifier between 1 and 64 characters");
  }
  return instance;
}

function parseShell(input: unknown): NonNullable<LinuxAgentPolicy["shell"]> {
  const value = requireRecord(input, "shell");
  rejectUnknownKeys(value, SHELL_KEYS, "shell");
  const executable = value.executable === undefined
    ? "/bin/sh"
    : requireAbsolutePath(value.executable, "shell.executable");
  const environmentAllowlist = value.environmentAllowlist === undefined
    ? []
    : requireStringArray(value.environmentAllowlist, "shell.environmentAllowlist");
  const candidate = {
    executable,
    timeoutMs: optionalInteger(value.timeoutMs, "shell.timeoutMs") ?? DEFAULT_SHELL_TIMEOUT_MS,
    maximumCommandLength: value.maximumCommandLength === undefined
      ? DEFAULT_MAXIMUM_COMMAND_LENGTH
      : requireInteger(value.maximumCommandLength, "shell.maximumCommandLength"),
    maximumOutputBytes: value.maximumOutputBytes === undefined
      ? DEFAULT_MAXIMUM_OUTPUT_BYTES
      : requireInteger(value.maximumOutputBytes, "shell.maximumOutputBytes"),
    environmentAllowlist,
  };
  resolveShellExecutionPolicy(candidate);
  return candidate as NonNullable<LinuxAgentPolicy["shell"]>;
}

function parseDisplay(input: unknown): NonNullable<LinuxAgentPolicy["display"]> {
  const value = requireRecord(input, "display");
  rejectUnknownKeys(value, DISPLAY_KEYS, "display");
  if (!new Set(["auto", "x11", "wayland", "headless"]).has(value.backend as string)) {
    throw new Error("display.backend must be auto, x11, wayland, or headless");
  }
  return { backend: value.backend as NonNullable<LinuxAgentPolicy["display"]>["backend"] };
}

function normalizeAllowedRoots(input: unknown): string[] {
  const roots = requireStringArray(input, "allowedRoots");
  if (roots.length === 0) throw new Error("allowedRoots must contain at least one root");
  if (roots.includes("*")) {
    if (roots.length !== 1) throw new Error("The wildcard allowed root must be used alone");
    return ["*"];
  }
  return [...new Set(roots.map(root => requireAbsolutePath(root, "allowedRoots")))];
}

function requireExecutionIdentity(value: unknown): LinuxAgentExecutionIdentity {
  if (typeof value !== "string" || !EXECUTION_IDENTITIES.has(value as LinuxAgentExecutionIdentity)) {
    throw new Error("executionIdentity must be desktop_user, dedicated_user, or privileged");
  }
  return value as LinuxAgentExecutionIdentity;
}

function optionalUid(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error("expectedUid must be a non-negative integer");
  return value as number;
}

function optionalInteger(value: unknown, label: string): number | undefined {
  return value === undefined ? undefined : requireInteger(value, label);
}

function requireInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value)) throw new Error(`${label} must be an integer`);
  return value as number;
}

function requireAbsolutePath(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || !path.isAbsolute(value)) {
    throw new Error(`${label} must be an absolute path`);
  }
  return path.resolve(value);
}

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean`);
  return value;
}

function requireStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== "string" || item.trim().length === 0)) {
    throw new Error(`${label} must be an array of non-empty strings`);
  }
  return value.map(item => item.trim());
}

function optionalBoundedString(value: unknown, label: string, maxLength: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength || /[\u0000-\u001f]/.test(value)) {
    throw new Error(`${label} must be a non-empty string no longer than ${maxLength} characters`);
  }
  return value.trim();
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function rejectUnknownKeys(value: Record<string, unknown>, allowed: Set<string>, label: string): void {
  const unknown = Object.keys(value).filter(key => !allowed.has(key));
  unknown.sort(compareStrings);
  if (unknown.length > 0) throw new Error(`${label} contains unknown field: ${unknown[0]}`);
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function isUnrestricted(roots: readonly string[]): boolean {
  return roots.length === 1 && roots[0] === "*";
}

function isInsideRoot(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function safeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 300) : "invalid configuration";
}
