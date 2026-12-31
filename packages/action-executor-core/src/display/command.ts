import { exec, execFile } from "node:child_process";

import { DisplayCommandResult } from "./types.js";

export type CommandProbe = (command: string) => Promise<boolean>;

export function runCommand(command: string): Promise<DisplayCommandResult> {
  return new Promise((resolve) => {
    exec(command, {}, (error: any, stdout, stderr) => {
      resolve({
        stdout,
        stderr,
        exitCode: typeof error?.code === "number" ? error.code : 0,
        error: error ?? undefined,
      });
    });
  });
}

export function runExecutable(file: string, args: string[] = []): Promise<DisplayCommandResult> {
  return new Promise((resolve) => {
    execFile(file, args, {}, (error: any, stdout, stderr) => {
      resolve({
        stdout,
        stderr,
        exitCode: typeof error?.code === "number" ? error.code : 0,
        error: error ?? undefined,
      });
    });
  });
}

export async function commandExists(command: string, platform = process.platform): Promise<boolean> {
  const result = platform === "win32"
    ? await runExecutable("where", [command])
    : await runExecutable("sh", ["-lc", `command -v ${shellQuote(command)}`]);

  return result.exitCode === 0 && !result.error;
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function windowsPowerShellCommand(script: string): string {
  return `powershell -NoProfile -Command ${JSON.stringify(script)}`;
}
