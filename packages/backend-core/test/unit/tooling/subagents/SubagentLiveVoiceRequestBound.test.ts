import assert from 'node:assert/strict';
import type { LLMProvider, LLMResponseOptions } from '../../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import type { LLMProviderRegistry } from '../../../../src/core/domain/ports/ai/llm/LLMProviderRegistry.js';
import { installSubagentLiveVoiceRequestBound } from '../../../integration/subagents/support/providers/SubagentLiveVoiceRequestBound.ts';

describe('Bounded internal voice qualification requests', () => {
  function setup() {
    const calls: LLMResponseOptions[] = [];
    const selected: LLMProvider = {
      id: 'azure',
      getModels: async () => [],
      isValidModel: async () => true,
      getResponse: async (options: LLMResponseOptions) => {
        calls.push(options);

        return { role: 'assistant', content: [] };
      },
      resolveRequestSettings: (_model: string, settings: LLMResponseOptions['settings']) => ({ maxTokens: 4096, ...settings })
    };
    const other = { id: 'other', getResponse: async () => ({ role: 'assistant', content: [] }) } as unknown as LLMProvider;
    const otherGetResponse = other.getResponse;
    const registry = { getLlmProviderForModel: async (model: string) => model === 'azure/gpt-6.1-sol' ? selected : other } as LLMProviderRegistry;

    return { selected, other, otherGetResponse, registry, calls };
  }
  it('applies the selected native cap and preserves reasoning, context and explicit lower limits', async () => {
    const { selected, other, otherGetResponse, registry, calls } = setup();

    await installSubagentLiveVoiceRequestBound(registry, 'azure/gpt-6.1-sol');
    const context = { userId: 'owner' };
    const input: LLMResponseOptions = {
      userId: 'owner',
      model: 'azure/gpt-6.1-sol',
      messages: [],
      settings: { reasoningEffort: 'high' },
      toolExecutionContext: context
    };

    await selected.getResponse(input);
    assert.deepEqual(calls[0].settings, { maxTokens: 4096, reasoningEffort: 'high' });
    assert.equal(calls[0].toolExecutionContext, context);
    assert.equal(calls[0].messages, input.messages);
    await selected.getResponse({ ...input, settings: { reasoningEffort: 'high', maxTokens: 512 } });
    assert.deepEqual(calls[1].settings, { maxTokens: 512, reasoningEffort: 'high' });
    assert.equal(other.getResponse, otherGetResponse);
  });
  it('bounds direct OpenAI intent calls even when the provider has no native settings resolver', async () => {
    const { selected, calls } = setup();
    const direct = { ...selected, id: 'openai', resolveRequestSettings: undefined };
    const registry = { getLlmProviderForModel: async () => direct } as unknown as LLMProviderRegistry;
    const model = 'openai/gpt-6.2-sol';

    await installSubagentLiveVoiceRequestBound(registry, model);
    await direct.getResponse({ userId: 'owner', model, messages: [], settings: { reasoningEffort: 'low' } });
    await direct.getResponse({ userId: 'owner', model, messages: [], settings: { maxTokens: 512 } });
    assert.deepEqual(calls.map(call => call.settings?.maxTokens), [4096, 512]);
    assert.equal(calls[0].settings?.reasoningEffort, 'low');
    assert.throws(() => direct.getResponse({ userId: 'owner', model, messages: [], settings: { maxTokens: 4097 } }), /physical guard/);
  });

  it('leaves task Run calls unchanged and rejects unselected models or oversized internal caps before dispatch', async () => {
    const { selected, registry, calls } = setup();

    await installSubagentLiveVoiceRequestBound(registry, 'azure/gpt-6.1-sol');
    const options: LLMResponseOptions = { userId: 'owner', model: 'azure/gpt-6.1-sol', messages: [], runId: 'task' };

    await selected.getResponse(options);
    assert.equal(calls[0], options);
    assert.throws(() => selected.getResponse({ ...options, runId: undefined, model: 'azure/other' }), /retain the selected model/);
    assert.throws(() => selected.getResponse({ ...options, runId: undefined, settings: { maxTokens: 4097 } }), /physical guard/);
    assert.equal(calls.length, 1);
    await assert.rejects(installSubagentLiveVoiceRequestBound(registry, 'openai/other'), /explicitly selected/);
  });
});
