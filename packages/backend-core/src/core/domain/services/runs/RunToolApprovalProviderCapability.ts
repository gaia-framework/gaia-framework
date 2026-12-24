import { externalProviderUsesToolCoordinator, registerExternalRunProvider } from './ProviderRunTurn.js';
import type { LLMProvider } from "../../ports/ai/llm/LLMProvider.js";
import type { LLMInfo } from "../../models/llms/LLMInfo.js";

const builtInApprovalAwareProviderIds = new Set([
  "perplexity",
  "requesty",
  "togetherai",
  "amazon",
  "openai",
  "azure",
  "anthropic",
  "google", "vertex",
  "groq",
  "deepseek", "cohere", "cloudflare",
  "meta", "minimax", "alibaba", "huggingface", "empero", "abliteration", "silkcompute",
  "cerebras", "foundry-local", "mistral",
  "nvidia", "opencode", "zai", "openrouter", "xai", "lmstudio", "ollama", "ollama-cloud",
]);

export function markFactoryProviderApprovalAware(provider: LLMProvider, codecVersion = 1): LLMProvider {
  return registerExternalRunProvider(provider, codecVersion);
}

export function hasToolCoordinator(provider: LLMProvider): boolean {
  return externalProviderUsesToolCoordinator(provider) ?? builtInApprovalAwareProviderIds.has(provider.id);
}

export function supportsPaintedImageEditing(provider: LLMProvider, model: string, info: LLMInfo | undefined): boolean {
  return info?.supportsTools === true && !info.supportsConversationalImageEditing
    && !provider.supportsConversationalImageEditing?.(model) && hasToolCoordinator(provider);
}

export function supportsSubagentCoordination(provider: LLMProvider, model: string): boolean {
  if (provider.supportsSubagentCoordination?.(model) === false) return false;
  return builtInApprovalAwareProviderIds.has(provider.id)
    ? hasToolCoordinator(provider)
    : provider.supportsSubagentCoordination?.(model) === true && hasToolCoordinator(provider);
}
