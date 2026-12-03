import { cp, mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getEmbeddedTarget } from "../targets/embeddedTargets.js";

export interface InitEmbeddedOptions {
  target?: string;
  name?: string;
  out?: string;
}

export async function initEmbeddedProject(options: InitEmbeddedOptions): Promise<string> {
  const target = getEmbeddedTarget(options.target);
  const projectName = sanitizeProjectName(options.name ?? target.defaultProjectName);
  const output = path.resolve(options.out ?? path.join("firmware", projectName));
  const source = path.join(getTemplateRoot(), target.templateDirectory);
  await mkdir(output, { recursive: true });
  await cp(source, output, { recursive: true, force: false, errorOnExist: false });
  if (target.includeFirmwareKitSources !== false) {
    await copyFirmwareKitSources(output);
  }
  await renameSketchFile(output, target.templateSketchFile, projectName);
  return output;
}

async function copyFirmwareKitSources(output: string): Promise<void> {
  await cp(getFirmwareKitSourceRoot(), path.join(output, "src", "gaia"), {
    recursive: true,
    force: true,
  });
}

async function renameSketchFile(output: string, templateSketchFile: string, projectName: string): Promise<void> {
  const source = path.join(output, templateSketchFile);
  const target = path.join(output, `${projectName}.ino`);
  if (source === target) {
    return;
  }
  await rename(source, target);
}

function sanitizeProjectName(value: string): string {
  const normalized = value.trim().replace(/[^a-zA-Z0-9_.-]+/g, "-");
  let start = 0;
  let end = normalized.length;
  while (start < end && normalized[start] === "-") start++;
  while (end > start && normalized[end - 1] === "-") end--;
  return normalized.slice(start, end) || "gaia-device";
}

function getTemplateRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "templates");
}

function getFirmwareKitSourceRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "firmware-kit-src");
}
