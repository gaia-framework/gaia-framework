import { externalProviderUsesToolCoordinator, registerExternalRunProvider } from './ProviderRunTurn.js';
import type { LLMProvider } from "../../ports/ai/llm/LLMProvider.js";

const builtInApprovalAwareProviderIds = new Set([
  "openai",
  "azure",
  "anthropic",
  "google",
  "groq",
  "deepseek", "cohere", "cloudflare",
  "meta",
  "cerebras", "foundry-local", "mistral",
  "nvidia", "openrouter", "xai", "lmstudio", "ollama", "ollama-cloud",
]);

export function markFactoryProviderApprovalAware(provider: LLMProvider, codecVersion = 1): LLMProvider {
  return registerExternalRunProvider(provider, codecVersion);
}

export function hasToolCoordinator(provider: LLMProvider): boolean {
  return externalProviderUsesToolCoordinator(provider) ?? builtInApprovalAwareProviderIds.has(provider.id);
}

export function supportsSubagentCoordination(provider: LLMProvider, model: string): boolean {
  if (provider.supportsSubagentCoordination?.(model) === false) return false;
  return builtInApprovalAwareProviderIds.has(provider.id)
    ? hasToolCoordinator(provider)
    : provider.supportsSubagentCoordination?.(model) === true && hasToolCoordinator(provider);
}
