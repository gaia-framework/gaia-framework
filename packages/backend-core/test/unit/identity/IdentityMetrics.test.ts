import assert from 'node:assert/strict';

import { IdentityReflectionProvider } from '../../../src/core/infrastructure/ai/memory/IdentityReflectionProvider.js';
import type { LLMProviderRegistry } from '../../../src/core/domain/ports/ai/llm/LLMProviderRegistry.js';
import type { LLMResponseOptions } from '../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import { IdentityMetrics } from '../../../src/core/application/services/identity/IdentityMetrics.js';
import type { MetricsService, MetricAttributes } from '../../../src/core/domain/ports/metrics/MetricsService.js';
import type { JournalEntry } from '../../../src/core/domain/models/identity/AdaptiveIdentity.js';
import { IdentityReflection } from '../../../src/core/application/services/identity/IdentityReflection.js';

describe('Adaptive Identity operational measurements', () => {
  const capture = () => {
    const calls: { name: string; value: number; attributes?: MetricAttributes }[] = [];
    const record = (name: string, value = 1, attributes?: MetricAttributes) => { calls.push({ name, value, attributes }); };
    const metrics = new IdentityMetrics({ incrementCounter: record, recordHistogram: record } as MetricsService);
    return { calls, metrics };
  };

  it('counts requests and only reported token and cost fields', () => {
    const { metrics, calls } = capture();
    metrics.requested();
    metrics.usage({ inputTokens: 25, outputTokens: 11, reasoningOutputTokens: 8, costMicroUnits: 73 });
    metrics.usage({});
    metrics.usage({ inputTokens: -1, outputTokens: Infinity, costMicroUnits: NaN });
    assert.deepEqual(calls.filter(x => x.name.endsWith('tokens_total')).map(x => [x.attributes?.type, x.value]),
      [['input', 25], ['output', 11], ['reasoning_output', 8]]);
    assert.deepEqual(calls.filter(x => x.name.includes('cost_micro_units')).map(x => x.value), [73]);
    assert.deepEqual(calls.at(-1)?.attributes, { tokens: false, cost: false });
  });

  it('measures voice acquisition and rejected scope without recording identifiers or source text', async () => {
    const { metrics, calls } = capture();
    await assert.rejects(() => metrics.timeContext('voice', async () =>
      metrics.checkProjectScope([{ projectId: 'private-foreign' } as JournalEntry], { version: 1, mode: 'project-only', projectId: 'local-only' })));
    assert.deepEqual(calls.map(x => x.name), ['adaptive_identity_scope_blocked_total', 'adaptive_identity_context_duration_ms']);
    assert.equal(calls[1].attributes?.channel, 'voice');
    assert(calls[1].value >= 0);
    assert.doesNotMatch(JSON.stringify(calls), /private-foreign|local-only/);
    metrics.revoked('Private message test');
    assert.equal(calls.at(-1)?.name, 'adaptive_identity_revoked_reads_total');
    assert.doesNotMatch(JSON.stringify(calls), /Private message/);
  });

  it('records the usage callback from the configured reflection model adapter', async () => {
    const { metrics, calls } = capture();
    const adapter = {
      supportsStructuredOutput: () => true,
      supportsToolFreeCompletion: () => true,
      getResponse: async (options: LLMResponseOptions) => {
        await options.toolExecutionContext?.onModelUsage?.({ inputTokens: 21, outputTokens: 7, costMicroUnits: 3 });
        return { role: 'assistant', content: [{ type: 'text', text: '{"entries":[]}' }] };
      },
    };
    const registry = { getLlmProviderForModel: () => Promise.resolve(adapter) } as unknown as LLMProviderRegistry;
    const reflect = new IdentityReflectionProvider(registry, 'test', metrics);
    const source = { messageId: 'private-message', userId: 'private-owner', lease: 'private-lease', source: 'We rehearsed the pauses together.' };
    await reflect.propose(source, new AbortController().signal);
    assert.equal(calls.find(entry => entry.name === 'adaptive_identity_model_requests_total')?.value, 1);
    assert.equal(calls.find(entry => entry.name === 'adaptive_identity_model_reported_cost_micro_units_total')?.value, 3);
    assert.deepEqual(calls.filter(entry => entry.name === 'adaptive_identity_model_tokens_total').map(entry => entry.value), [21, 7]);
    assert.doesNotMatch(JSON.stringify(calls), /private-owner|private-message|rehearsed/);
  });

  it('distinguishes unsupported evidence and shadow evaluation from accepted writes', async () => {
    const seen: unknown[] = [];
    const quote = 'We rehearsed the pauses together.';
    const reflection = new IdentityReflection({
      claim: async () => ({ messageId: 'x', userId: 'owner', lease: 'a', source: quote }),
      finish: async (_task, entries) => entries.length,
      retry: async () => assert.fail('unexpected retry'),
    }, async () => [
      { kind: 'experience', content: 'The owner reported a rehearsal.', evidence: quote },
      { kind: 'reflection', content: 'An unsupported conclusion.', evidence: 'A fabricated quote.' },
    ], Date.now, value => seen.push(value));
    await reflection.cycle(new AbortController().signal, 10, true);
    assert.deepEqual(seen, [{ proposed: 2, unsupported: 1, accepted: 0, shadow: true }]);
  });
});
