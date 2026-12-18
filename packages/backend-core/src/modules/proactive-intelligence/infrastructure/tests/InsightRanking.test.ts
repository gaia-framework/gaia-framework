import { strict as assert } from 'node:assert';
import { Container } from 'inversify';
import { AgentInvocationServiceImpl } from '../../../../core/application/services/agents/AgentInvocationServiceImpl.js';
import type { MessageContentInput } from '../../../../core/domain/models/messages/Message.js';
import type { LLMProvider, LLMResponseOptions } from '../../../../core/domain/ports/ai/llm/LLMProvider.js';
import { LLMProviderRegistryImpl } from '../../../../core/infrastructure/ai/llm/LLMProviderRegistryImpl.js';
import { openaiModelInfo } from '../../../../core/infrastructure/ai/llm/providers/openai/OpenAIConfig.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { day, iso, personal, type Candidate } from '../../domain/Insight.js';
import { GaiaSources } from '../sources/GaiaSources.js';

const owner = 'test-owner';
const now = Date.UTC(2027, 0, 15, 12);
function commitment(title: string): Candidate {
  return {
    ...personal,
    key: title,
    title,
    kind: 'commitment',
    urgent: false,
    summary: 'Private summary',
    why: 'Private reason',
    classification: 'supported',
    evidence: [{ source: 'memory', label: 'Owner', excerpt: 'Private evidence', observedAt: iso(now) }],
    verifiedAt: iso(now),
    expiresAt: iso(now + day),
    actions: [],
  };
}
const candidates = [commitment('A'.repeat(150)), commitment('Check the schedule')];

// Keep the real registry and invocation service so assertions see the provider's user message.
function fixture(model: string, content: MessageContentInput[], { structured = false, toolFree = true } = {}) {
  const calls: LLMResponseOptions[] = [];
  const provider: LLMProvider = {
    id: model.split('/')[0],
    isValidModel: async (id) => id === model,
    supportsToolFreeCompletion: (id) => id === model && toolFree,
    supportsStructuredOutput: (id) => id === model && structured,
    getModels: async () => [],
    async getResponse(request) {
      calls.push(request);
      if (!structured && (request.outputFormat || request.outputSchema || request.requireCompleteOutput)) {
        throw new Error('This deployment accepts plain text only');
      }
      return { role: 'assistant', content };
    },
  };
  const container = new Container();
  container.bind(CoreTypes.KnexClient).toConstantValue({});
  const registry = new LLMProviderRegistryImpl(() => [provider]);
  container.bind(CoreTypes.AgentInvocationService).toConstantValue(new AgentInvocationServiceImpl(registry));
  const sources = new GaiaSources(container, {
    model,
    enabled: true,
    actionsEnabled: false,
    shadow: false,
    dailyModelLimit: 1,
    dailyNotificationLimit: 3,
    reconcileIntervalMs: 60_000,
  });
  return { calls, rank: () => sources.rank(owner, candidates, model) };
}

describe('Insights model ranking', () => {
  it('asks for JSON in the user message and sends only bounded ranking fields', async () => {
    const { calls, rank } = fixture('openai/gpt-6-luna', [{ type: 'text', text: '{"order":[1,0]}' }], {
      structured: true,
    });
    await rank();
    assert.equal(calls.length, 1);
    const [request] = calls;
    assert.equal(request.outputSchema?.name, 'insight_ranking');
    assert.equal(request.outputSchema?.schema.additionalProperties, false);
    assert.deepEqual(request.outputSchema?.schema.required, ['order']);
    assert.equal(request.requireCompleteOutput, true);
    assert.deepEqual(request.tools, []);
    assert.equal(request.conversationId, null);
    assert.equal(request.messages.length, 1);
    assert.equal(request.messages[0].role, 'user');
    const [part] = request.messages[0].content;
    assert.ok(part.type === 'text');
    const input = JSON.parse(part.text);
    assert.match(input.responseFormat, /\bJSON\b/);
    assert.deepEqual(input.candidates, [
      { i: 0, kind: 'commitment', title: 'A'.repeat(120), urgent: false },
      { i: 1, kind: 'commitment', title: 'Check the schedule', urgent: false },
    ]);
    assert.doesNotMatch(part.text, /Private/);
  });

  it('joins final text in order and ignores reasoning and intermediate output', async () => {
    const { rank } = fixture('azure/team-deployment', [
      { type: 'reasoning_text', text: '{"order":[0,1]}' },
      { type: 'text', text: '{"order":[' },
      { type: 'intermediate_text', text: 'Checking...' },
      { type: 'text', text: '1,0]}' },
    ]);
    assert.deepEqual(await rank(), [1, 0]);
  });

  it('passes the configured model through for GPT-5, GPT-6, Azure aliases and other providers', async () => {
    const models = openaiModelInfo.filter((m) => /^openai\/gpt-[56](?:[.-]|$)/.test(m.id));
    assert.ok(models.some((m) => m.id === 'openai/gpt-5.6'));
    assert.ok(models.some((m) => m.id === 'openai/gpt-6.3-astra'));
    for (const { id: model, supportsStructuredOutputs } of [
      ...models,
      { id: 'azure/team-deployment', supportsStructuredOutputs: true },
      { id: 'custom/priority-model', supportsStructuredOutputs: false },
    ]) {
      const { calls, rank } = fixture(model, [{ type: 'text', text: '{"order":[1,0]}' }], {
        structured: supportsStructuredOutputs,
      });
      assert.deepEqual(await rank(), [1, 0], model);
      assert.deepEqual(calls.map((call) => call.model), [model]);
      assert.equal(!!calls[0].outputSchema, !!supportsStructuredOutputs, model);
    }
  });

  it('withholds titles from models that can turn on implicit tools', async () => {
    const { calls, rank } = fixture('custom/research', [], { toolFree: false });
    await assert.rejects(rank(), /tool-free/);
    assert.equal(calls.length, 0);
  });

  it('never treats reasoning alone as a ranking and preserves strict output validation', async () => {
    const model = 'custom/priority-model';
    const { rank } = fixture(model, [{ type: 'reasoning_text', text: '{"order":[1,0]}' }]);
    assert.deepEqual(await rank(), []);
    for (const text of ['invalid', '{"order":[1,2]}', '{"order":[1,0],"extra":true}']) {
      await assert.rejects(fixture(model, [{ type: 'text', text }]).rank());
    }
  });
});
