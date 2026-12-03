import fs from "node:fs";
import path from "node:path";
import { validateLinuxAgentInstance } from "./policy.js";

export interface LinuxAgentProcessLease {
  path: string;
  release(): void;
}

export function acquireLinuxAgentProcessLease(options: {
  instance: string;
  configDir: string;
  pid?: number;
}): LinuxAgentProcessLease {
  const instance = validateLinuxAgentInstance(options.instance);
  const pid = options.pid ?? process.pid;
  const directory = path.join(options.configDir, "linux");
  const leasePath = path.join(directory, `${instance}.lock`);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return createProcessLease(leasePath, pid);
    } catch (error) {
      if (!isAlreadyExists(error)) throw error;
      reclaimStaleLease(leasePath, instance);
    }
  }
  throw new Error(`Could not acquire the linux agent lease for instance ${instance}`);
}

function createProcessLease(leasePath: string, pid: number): LinuxAgentProcessLease {
  const descriptor = fs.openSync(leasePath, "wx", 0o600);
  fs.writeFileSync(descriptor, `${pid}\n`, { encoding: "utf8" });
  fs.closeSync(descriptor);
  let released = false;
  return {
    path: leasePath,
    release() {
      if (released) return;
      released = true;
      try {
        if (readLeasePid(leasePath) === pid) fs.unlinkSync(leasePath);
      } catch {
        // The lease was already removed during shutdown.
      }
    },
  };
}

function reclaimStaleLease(leasePath: string, instance: string): void {
  const existingPid = readLeasePid(leasePath);
  if (existingPid !== undefined && isProcessRunning(existingPid)) {
    throw new Error(`Linux agent instance ${instance} is already running`);
  }
  try {
    fs.unlinkSync(leasePath);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

function readLeasePid(leasePath: string): number | undefined {
  try {
    const value = Number.parseInt(fs.readFileSync(leasePath, "utf8").trim(), 10);
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isAlreadyExists(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "EEXIST";
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}
