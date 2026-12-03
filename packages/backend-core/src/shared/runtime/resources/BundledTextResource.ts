import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function readPackageName(packageJsonPath: string): string | undefined {
  try {
    const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
      name?: unknown;
    };
    return typeof packageJson.name === "string" ? packageJson.name : undefined;
  } catch {
    return undefined;
  }
}

export function resolvePackageRoot(
  packageName: string,
  moduleUrl: string,
  errorMessage: string,
): string {
  let currentDirectory = path.dirname(fileURLToPath(moduleUrl));

  while (true) {
    const packageJsonPath = path.join(currentDirectory, "package.json");
    if (existsSync(packageJsonPath) && readPackageName(packageJsonPath) === packageName) {
      return currentDirectory;
    }

    const parentDirectory = path.dirname(currentDirectory);
    if (parentDirectory === currentDirectory) throw new Error(errorMessage);
    currentDirectory = parentDirectory;
  }
}

export function normalizeBundledTextResource(
  value: unknown,
  label: string,
  maximumBytes: number,
): string {
  if (typeof value !== "string") throw new Error(`${label} must be a string.`);
  if (value.includes("\0")) throw new Error(`${label} contains a NUL character.`);

  const normalized = value
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (!normalized) throw new Error(`${label} must not be empty.`);
  const byteLength = Buffer.byteLength(normalized, "utf8");
  if (byteLength > maximumBytes) {
    throw new Error(`${label} exceeds the ${maximumBytes}-byte limit.`);
  }
  return normalized;
}
