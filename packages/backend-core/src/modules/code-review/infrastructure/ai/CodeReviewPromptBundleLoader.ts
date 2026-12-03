import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { CodeReviewPromptBundle } from "../../application/ports/CodeReviewPromptBundle.js";
import {
  normalizeBundledTextResource,
  resolvePackageRoot,
} from "../../../../shared/runtime/resources/BundledTextResource.js";

const PACKAGE_NAME = "@gaia-framework/backend-core";
const MAXIMUM_PROMPT_BYTES = 128 * 1024;
const PROMPT_DIRECTORY = path.join("resources", "prompts");

const RESOURCES = Object.freeze({
  reviewInstructions: "code-review-agent.md",
  verificationInstructions: "code-review-verifier.md",
  reportInstructions: "code-review-report.md",
});

let bundledPromptBundle: CodeReviewPromptBundle | undefined;

export function resolveCodeReviewPackageRoot(moduleUrl: string = import.meta.url): string {
  return resolvePackageRoot(
    PACKAGE_NAME,
    moduleUrl,
    `Unable to locate the ${PACKAGE_NAME} package root for bundled code-review prompt resources.`,
  );
}

export function loadCodeReviewPromptBundleFromPackageRoot(packageRoot: string): CodeReviewPromptBundle {
  const prompts = Object.fromEntries(Object.entries(RESOURCES).map(([key, resourceName]) => [
    key,
    readPromptResource(packageRoot, resourceName),
  ])) as unknown as Omit<CodeReviewPromptBundle, "contentHash">;

  return Object.freeze({
    ...prompts,
    contentHash: computeBundleHash(prompts),
  });
}

export function getBundledCodeReviewPromptBundle(): CodeReviewPromptBundle {
  bundledPromptBundle ??= loadCodeReviewPromptBundleFromPackageRoot(resolveCodeReviewPackageRoot());
  return bundledPromptBundle;
}

function readPromptResource(packageRoot: string, resourceName: string): string {
  const resourcePath = path.join(packageRoot, PROMPT_DIRECTORY, resourceName);
  const label = `Code-review prompt template "${resourceName}"`;
  try {
    return normalizeBundledTextResource(
      readFileSync(resourcePath, "utf8"),
      label,
      MAXIMUM_PROMPT_BYTES,
    );
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(label)) throw error;
    const reason = typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "unknown read error";
    throw new Error(`Unable to load code-review prompt resource "${resourceName}": ${reason}`, {
      cause: error,
    });
  }
}

function computeBundleHash(prompts: Omit<CodeReviewPromptBundle, "contentHash">): string {
  const hash = createHash("sha256");
  for (const key of Object.keys(RESOURCES)
    .sort((left, right) => left.localeCompare(right)) as Array<keyof typeof RESOURCES>) {
    hash.update(key, "utf8").update("\0").update(prompts[key], "utf8").update("\0");
  }
  return hash.digest("hex");
}
