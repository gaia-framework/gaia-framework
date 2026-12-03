import type { Container } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import type { LLMProviderRegistry } from "../../../../core/domain/ports/ai/llm/LLMProviderRegistry.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import type { GitHubAppProfileResolver } from "../../../../shared/integrations/github/GitHubAppProfile.js";
import type { CodeReviewRuntimeConfig } from "../../application/ports/CodeReviewRuntimeConfig.js";
import { CodeReviewTypes } from "./types.js";
import { resolveApprovedGitHubActionsWorkflows } from "../auth/GitHubActionsWorkflowApprovalConfig.js";

export async function validateCodeReviewConfiguration(container: Container): Promise<void> {
  const runtime = container.get<CodeReviewRuntimeConfig>(CodeReviewTypes.CodeReviewRuntimeConfig);
  runtime.assertSafeTestingConfiguration();
  if (!runtime.isEnabled()) return;
  const config = container.get<ConfigService>(SharedTypes.ConfigService);
  if (resolveApprovedGitHubActionsWorkflows(config).length === 0) {
    throw new Error("Code review requires at least one pinned approved workflow");
  }
  const profile = await container
    .get<GitHubAppProfileResolver>(SharedTypes.GitHubAppProfileResolver)
    .resolve(runtime.appProfile());
  if (!profile.appSlug) throw new Error("Code-review GitHub App profile requires appSlug");
  if (!profile.webhookSecret) throw new Error("Code-review GitHub App profile requires webhookSecret");
  await container
    .get<LLMProviderRegistry>(SharedTypes.LLMProviderRegistry)
    .getLlmProviderForModel(runtime.defaultPolicy().model);
}
