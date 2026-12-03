import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import process from "node:process";
import type { ActionEnvironment, ShellExecutionPolicy } from "../types.js";

export const DEFAULT_SHELL_TIMEOUT_MS = 120_000;
export const MAXIMUM_SHELL_TIMEOUT_MS = 30 * 60_000;
export const DEFAULT_MAXIMUM_COMMAND_LENGTH = 8_192;
export const DEFAULT_MAXIMUM_OUTPUT_BYTES = 1024 * 1024;
export const MAXIMUM_SHELL_OUTPUT_BYTES = 8 * 1024 * 1024;

const BASE_ENVIRONMENT_NAMES = new Set([
  "COLORTERM",
  "DBUS_SESSION_BUS_ADDRESS",
  "DISPLAY",
  "HOME",
  "LANG",
  "LANGUAGE",
  "LOGNAME",
  "SHELL",
  "TERM",
  "TMP",
  "TMPDIR",
  "TEMP",
  "TZ",
  "USER",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "XDG_CURRENT_DESKTOP",
  "XDG_RUNTIME_DIR",
  "XDG_SESSION_TYPE",
]);

const SENSITIVE_ENVIRONMENT_NAME = /(?:AUTH|COOKIE|CREDENTIAL|KEY|PASSWORD|SECRET|TOKEN)/i;
const SENSITIVE_ENVIRONMENT_PREFIX = /^(?:AWS|AZURE|GAIA|GCP|GOOGLE|NPM|YARN)_/i;
const WINDOWS_DIRECTORY = String.raw`C:\Windows`;
const WINDOWS_SYSTEM_DIRECTORY = path.win32.join(WINDOWS_DIRECTORY, "System32");
const WINDOWS_TASKKILL_EXECUTABLE = path.win32.join(WINDOWS_SYSTEM_DIRECTORY, "taskkill.exe");
const SAFE_EXECUTABLE_PATH = process.platform === "win32"
  ? `${WINDOWS_SYSTEM_DIRECTORY};${WINDOWS_DIRECTORY}`
  : "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

export interface BoundedShellExecutionResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  cancelled: boolean;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  error?: string;
}

interface ResolvedShellExecutionPolicy {
  executable: string;
  timeoutMs: number | null;
  maximumCommandLength: number;
  maximumOutputBytes: number;
  environmentAllowlist: string[];
}

export async function executeBoundedShellCommand(
  command: string,
  cwd: string,
  environment: ActionEnvironment,
): Promise<BoundedShellExecutionResult> {
  const policy = resolveShellExecutionPolicy(environment.shell);
  if (typeof command !== "string" || command.trim().length === 0) {
    throw new Error("Shell command is required");
  }
  if (command.length > policy.maximumCommandLength) {
    throw new Error(`Shell command exceeds the ${policy.maximumCommandLength}-character limit`);
  }
  if (environment.abortSignal?.aborted) {
    return cancelledResult();
  }

  return new Promise<BoundedShellExecutionResult>((resolve) => {
    const child = spawn(command, {
      cwd,
      detached: process.platform !== "win32",
      env: buildSanitizedShellEnvironment(process.env, policy.environmentAllowlist),
      shell: policy.executable,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout = createBoundedCollector(policy.maximumOutputBytes);
    const stderr = createBoundedCollector(policy.maximumOutputBytes);
    let timedOut = false;
    let cancelled = false;
    let spawnError: Error | undefined;
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;

    child.stdout?.on("data", chunk => {
      stdout.append(chunk);
      environment.onShellOutput?.('stdout', chunk);
    });
    child.stderr?.on("data", chunk => {
      stderr.append(chunk);
      environment.onShellOutput?.('stderr', chunk);
    });

    const terminate = () => {
      forceKillTimer ??= terminateProcessTree(child);
    };
    const timeout = policy.timeoutMs === null ? undefined : setTimeout(() => {
      timedOut = true;
      terminate();
    }, policy.timeoutMs);
    timeout?.unref?.();

    const onAbort = () => {
      cancelled = true;
      terminate();
    };
    environment.abortSignal?.addEventListener("abort", onAbort, { once: true });

    child.once("error", error => {
      spawnError = error;
    });
    child.once("close", (exitCode, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      environment.abortSignal?.removeEventListener("abort", onAbort);
      const output = stdout.finish();
      const errors = stderr.finish();
      resolve({
        stdout: output.text,
        stderr: errors.text,
        exitCode,
        signal,
        timedOut,
        cancelled,
        stdoutTruncated: output.truncated,
        stderrTruncated: errors.truncated,
        ...(spawnError ? { error: boundedError(spawnError.message) } : {}),
      });
    });
  });
}

export function buildSanitizedShellEnvironment(
  source: NodeJS.ProcessEnv,
  additionalNames: readonly string[] = [],
): NodeJS.ProcessEnv {
  const requestedNames = new Set([...BASE_ENVIRONMENT_NAMES, ...additionalNames]);
  const result: NodeJS.ProcessEnv = { PATH: SAFE_EXECUTABLE_PATH };
  for (const name of requestedNames) {
    if (name === "PATH") continue;
    if (!isSafeEnvironmentName(name)) continue;
    const value = source[name];
    if (value !== undefined) result[name] = value;
  }
  return result;
}

export function resolveShellExecutionPolicy(policy: ShellExecutionPolicy = {}): ResolvedShellExecutionPolicy {
  return {
    executable: policy.executable?.trim() || defaultShellExecutable(),
    timeoutMs: policy.timeoutMs === null
      ? null
      : boundedInteger(policy.timeoutMs, DEFAULT_SHELL_TIMEOUT_MS, 1, MAXIMUM_SHELL_TIMEOUT_MS),
    maximumCommandLength: boundedInteger(policy.maximumCommandLength, DEFAULT_MAXIMUM_COMMAND_LENGTH, 1, DEFAULT_MAXIMUM_COMMAND_LENGTH),
    maximumOutputBytes: boundedInteger(policy.maximumOutputBytes, DEFAULT_MAXIMUM_OUTPUT_BYTES, 1, MAXIMUM_SHELL_OUTPUT_BYTES),
    environmentAllowlist: normalizeEnvironmentAllowlist(policy.environmentAllowlist),
  };
}

function defaultShellExecutable(): string {
  return process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : "/bin/sh";
}

function normalizeEnvironmentAllowlist(names: readonly string[] | undefined): string[] {
  if (!names) return [];
  const normalized = new Set<string>();
  for (const name of names) {
    const value = typeof name === "string" ? name.trim() : "";
    if (!isSafeEnvironmentName(value)) {
      throw new Error(`Shell environment variable is not permitted: ${value || "(empty)"}`);
    }
    normalized.add(value);
  }
  return [...normalized].sort(compareStrings);
}

function isSafeEnvironmentName(name: string): boolean {
  return /^[A-Za-z_]\w{0,127}$/.test(name)
    && !SENSITIVE_ENVIRONMENT_NAME.test(name)
    && !SENSITIVE_ENVIRONMENT_PREFIX.test(name);
}

function boundedInteger(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`Shell execution limit must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

function createBoundedCollector(maximumBytes: number) {
  const chunks: Buffer[] = [];
  let byteLength = 0;
  let wasTruncated = false;
  return {
    append(chunk: Buffer | string) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = maximumBytes - byteLength;
      if (remaining > 0) {
        const accepted = buffer.subarray(0, remaining);
        chunks.push(accepted);
        byteLength += accepted.byteLength;
      }
      if (buffer.byteLength > remaining) wasTruncated = true;
    },
    finish() {
      const bytes = Buffer.concat(chunks, byteLength);
      // At EOF an invalid sequence is replaced normally. At the cap, omit an unfinished character.
      const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes, { stream: wasTruncated });
      if (Buffer.byteLength(text) <= maximumBytes) return { text, truncated: wasTruncated };

      // Replacement characters for invalid input can use more bytes than the original stream.
      const prefix = Buffer.from(text).subarray(0, maximumBytes);
      return {
        text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(prefix, { stream: true }),
        truncated: true,
      };
    },
  };
}

function terminateProcessTree(child: ChildProcess): ReturnType<typeof setTimeout> | undefined {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return undefined;
  try {
    if (process.platform === "win32") {
      const terminator = spawn(
        WINDOWS_TASKKILL_EXECUTABLE,
        ["/pid", String(child.pid), "/t", "/f"],
        { stdio: "ignore", windowsHide: true },
      );
      terminator.unref();
      return undefined;
    }
    process.kill(-child.pid, "SIGTERM");
    const forceTimer = setTimeout(() => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // The process group already exited.
      }
    }, 2_000);
    forceTimer.unref?.();
    return forceTimer;
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // The process already exited.
    }
    return undefined;
  }
}

function cancelledResult(): BoundedShellExecutionResult {
  return {
    stdout: "",
    stderr: "",
    exitCode: null,
    signal: null,
    timedOut: false,
    cancelled: true,
    stdoutTruncated: false,
    stderrTruncated: false,
  };
}

function boundedError(message: string): string {
  return message.slice(0, 1_000);
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
