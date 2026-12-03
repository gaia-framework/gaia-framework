import assert from 'node:assert/strict';
import type { LLMProviderRegistry } from '../../../../../src/core/domain/ports/ai/llm/LLMProviderRegistry.js';

/** Qualification-only cap for internal voice intent requests outside a task Run. */
export async function installSubagentLiveVoiceRequestBound(registry: LLMProviderRegistry, model: string): Promise<void> {
  assert(['azure/gpt-6.1-sol', 'openai/gpt-6.2-sol'].includes(model), 'Only the explicitly selected qualification models are supported');
  const provider = await registry.getLlmProviderForModel(model);

  assert.equal(provider.id, model.split('/')[0]);
  if (provider.id === 'azure') assert(provider.resolveRequestSettings, 'The selected Azure provider must resolve its native request settings');
  const getResponse = provider.getResponse.bind(provider);

  provider.getResponse = options => {
    if (options.runId || options.toolExecutionContext?.executionSession) return getResponse(options);

    assert.equal(options.model, model, 'Internal voice requests must retain the selected model');
    const settings = provider.id === 'openai'
      ? { maxTokens: 4096, ...options.settings }
      : provider.resolveRequestSettings!(model, options.settings);

    assert(Number.isSafeInteger(settings?.maxTokens) && settings!.maxTokens! >= 1 && settings!.maxTokens! <= 4096,
      'Internal voice qualification requires a resolved output cap within the physical guard');

    return getResponse({ ...options, settings });
  };
}
