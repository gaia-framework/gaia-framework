import { readFileSync } from "node:fs";
import path from "node:path";
import type { SubagentPromptTemplates } from '../../domain/models/prompts/SubagentPromptTemplates.js';
import {
  GaiaPromptOverrides,
  GaiaPromptTemplates,
} from "../../domain/models/prompts/GaiaPromptTemplates.js";
import {
  normalizeBundledTextResource,
  resolvePackageRoot,
} from "../../../shared/runtime/resources/BundledTextResource.js";

const BACKEND_CORE_PACKAGE_NAME = "@gaia-framework/backend-core";
const MAX_PROMPT_TEMPLATE_BYTES = 128 * 1024;
const PROMPT_RESOURCE_DIRECTORY = path.join("resources", "prompts");

let bundledTemplates: GaiaPromptTemplates | undefined;
let bundledSubagentTemplates: SubagentPromptTemplates | undefined;

export function resolveBackendCorePackageRoot(moduleUrl: string = import.meta.url): string {
  return resolvePackageRoot(
    BACKEND_CORE_PACKAGE_NAME,
    moduleUrl,
    `Unable to locate the ${BACKEND_CORE_PACKAGE_NAME} package root for bundled GAIA prompt resources.`,
  );
}

export function normalizeGaiaPromptTemplate(
  value: unknown,
  resourceName: string,
): string {
  return normalizeBundledTextResource(
    value,
    `GAIA prompt template "${resourceName}"`,
    MAX_PROMPT_TEMPLATE_BYTES,
  );
}

function readPromptResource(packageRoot: string, resourceName: string): string {
  const resourcePath = path.join(
    packageRoot,
    PROMPT_RESOURCE_DIRECTORY,
    resourceName,
  );

  try {
    return normalizeGaiaPromptTemplate(
      readFileSync(resourcePath, "utf8"),
      resourceName,
    );
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("GAIA prompt template")) {
      throw error;
    }

    const reason = typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "unknown read error";

    throw new Error(
      `Unable to load GAIA prompt resource "${resourceName}": ${reason}`,
      { cause: error },
    );
  }
}

export function loadGaiaPromptTemplatesFromPackageRoot(
  packageRoot: string,
): GaiaPromptTemplates {
  return Object.freeze({
    defaultSystemMessage: readPromptResource(packageRoot, "default-system.md"),
    memoryMessagePrefix: readPromptResource(packageRoot, "memory-context.md"),
    conversationRecapInstructions: readPromptResource(packageRoot, "conversation-recap.md"),
  });
}

export function getBundledGaiaPromptTemplates(): GaiaPromptTemplates {
  bundledTemplates ??= loadGaiaPromptTemplatesFromPackageRoot(
    resolveBackendCorePackageRoot(),
  );

  return bundledTemplates;
}

export function loadLiveConversationInstructions(): string {
  return readPromptResource(resolveBackendCorePackageRoot(), 'live-conversation.md');
}

export function loadSubagentPromptTemplatesFromPackageRoot(packageRoot: string): SubagentPromptTemplates {
  return Object.freeze({
    parentCoordination: readPromptResource(packageRoot, 'subagent-parent.md'),
    childCoordination: readPromptResource(packageRoot, 'subagent-child.md'),
  });
}

export function getBundledSubagentPromptTemplates(): SubagentPromptTemplates {
  bundledSubagentTemplates ??= loadSubagentPromptTemplatesFromPackageRoot(resolveBackendCorePackageRoot());

  return bundledSubagentTemplates;
}

export function loadLiveTaskInstructions(): string {
  return readPromptResource(resolveBackendCorePackageRoot(), 'live-task-intent.md');
}

export function resolveGaiaPromptTemplates(
  overrides?: GaiaPromptOverrides,
): GaiaPromptTemplates {
  const defaults = getBundledGaiaPromptTemplates();

  return Object.freeze({
    defaultSystemMessage: overrides?.defaultSystemMessage === undefined
      ? defaults.defaultSystemMessage
      : normalizeGaiaPromptTemplate(
        overrides.defaultSystemMessage,
        "defaultSystemMessage override",
      ),
    memoryMessagePrefix: overrides?.memoryMessagePrefix === undefined
      ? defaults.memoryMessagePrefix
      : normalizeGaiaPromptTemplate(
        overrides.memoryMessagePrefix,
        "memoryMessagePrefix override",
      ),
    conversationRecapInstructions: overrides?.conversationRecapInstructions === undefined
      ? defaults.conversationRecapInstructions
      : normalizeGaiaPromptTemplate(
        overrides.conversationRecapInstructions,
        "conversationRecapInstructions override",
      ),
  });
}

export function gaiaPromptTemplatesEqual(
  left: GaiaPromptTemplates,
  right: GaiaPromptTemplates,
): boolean {
  return left.defaultSystemMessage === right.defaultSystemMessage &&
    left.memoryMessagePrefix === right.memoryMessagePrefix &&
    left.conversationRecapInstructions === right.conversationRecapInstructions;
}
