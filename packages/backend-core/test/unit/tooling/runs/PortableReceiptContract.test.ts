import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DENSE_RECEIPT_INSTRUCTIONS, DENSE_RETENTION_INSTRUCTIONS } from '../../../acceptance/runs/DensePortableRetentionScenario.ts';
import { createPortableWindowDriver, PortableWindowBudget, type PortableWindowProvider } from '../../../acceptance/runs/PortableModelWindowProviders.ts';

describe('Portable receipt wire contract', () => {
  for (const provider of ['google', 'anthropic'] as const) {
    it(`${provider} counts and sends the same native receipt envelope without answer hints or structured output`, async () => {
      const receipt = `receipt-${randomUUID()}`;
      const bodies: Record<string, unknown>[] = [];
      const budget = receiptBudget(provider, bodies, receipt, 100);
      const driver = withSyntheticKey(provider, () => createPortableWindowDriver(provider, budget, { contextWindowTokens: 96000 }));
      const answer = await driver.receipt(toolCall(provider), 'native-call', receipt, AbortSignal.timeout(5000));
      assert.equal(answer.text, receipt);
      assert.equal(bodies.length, 2);
      const count = envelope(provider, bodies[0]);
      const generation = envelope(provider, bodies[1]);
      assert.deepEqual(count, generation);
      assert(DENSE_RECEIPT_INSTRUCTIONS.startsWith(DENSE_RETENTION_INSTRUCTIONS));
      assert.equal(generation.instructions, DENSE_RECEIPT_INSTRUCTIONS);
      assert(!generation.instructions.includes(receipt));
      assert.equal(JSON.stringify(generation.messages).split(receipt).length - 1, 1);
      assert(JSON.stringify(generation.messages).includes('native-call'));
      assert(JSON.stringify(generation.messages).includes(provider === 'google' ? 'functionResponse' : 'tool_result'));
      assert.deepEqual(generation.tools, []);
      assert(!JSON.stringify(bodies).includes('response_format'));
      assert(!JSON.stringify(bodies).includes('responseMimeType'));
      assert(!JSON.stringify(bodies).includes('output_config'));
      assert.equal(budget.snapshot().countRequests, 1);
      assert.equal(budget.snapshot().continuationRequests, 1);
    });

    it(`${provider} stops before generation when the counted receipt envelope exceeds its window`, async () => {
      const bodies: Record<string, unknown>[] = [];
      const budget = receiptBudget(provider, bodies, 'unused-receipt', 95000);
      const driver = withSyntheticKey(provider, () => createPortableWindowDriver(provider, budget, { contextWindowTokens: 96000 }));
      await assert.rejects(driver.receipt(toolCall(provider), 'native-call', 'unused-receipt', AbortSignal.timeout(5000)),
        /exact receipt envelope must fit/);
      assert.equal(bodies.length, 1);
      assert.equal(budget.snapshot().generationRequests, 0);
    });
  }
});

function receiptBudget(provider: PortableWindowProvider, bodies: Record<string, unknown>[], receipt: string, tokens: number): PortableWindowBudget {
  return new PortableWindowBudget(async () => {}, async (input, init) => {
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : await (input as Request).clone().text());
    bodies.push(body);
    const url = new URL(input instanceof Request ? input.url : String(input));
    const counting = url.pathname.endsWith(':countTokens') || url.pathname.endsWith('/count_tokens');
    const result = counting ? countResponse(provider, tokens) : generationResponse(provider, receipt, tokens);
    return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } });
  }, 1, { maximumCounts: 1, maximumContinuationRequests: 1 });
}

function countResponse(provider: PortableWindowProvider, tokens: number): Record<string, unknown> {
  return provider === 'google' ? { totalTokens: tokens } : { input_tokens: tokens };
}

function generationResponse(provider: PortableWindowProvider, receipt: string, tokens: number): Record<string, unknown> {
  if (provider === 'google') {
    return {
      candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: receipt }] } }],
      usageMetadata: { promptTokenCount: tokens, candidatesTokenCount: 10, totalTokenCount: tokens + 10 },
    };
  }

  return {
    id: 'synthetic-response', type: 'message', role: 'assistant', model: 'claude-sonnet-4-6',
    content: [{ type: 'text', text: receipt }], stop_reason: 'end_turn', stop_sequence: null,
    usage: { input_tokens: tokens, output_tokens: 10 },
  };
}

function withSyntheticKey<T>(provider: PortableWindowProvider, create: () => T): T {
  const name = provider === 'google' ? 'GOOGLE_AI_API_KEY' : 'ANTHROPIC_API_KEY';
  const previous = process.env[name];
  process.env[name] = 'synthetic-offline-key';
  try {
    return create();
  } finally {
    if (previous === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = previous;
    }
  }
}

function toolCall(provider: PortableWindowProvider): unknown[] {
  return provider === 'google' ? [{ role: 'model', parts: [{ functionCall: { id: 'native-call', name: 'submit_pending_tasks', args: { tasks: [] } } }] }]
    : [{ role: 'assistant', content: [{ type: 'tool_use', id: 'native-call', name: 'submit_pending_tasks', input: { tasks: [] } }] }];
}

function envelope(provider: PortableWindowProvider, body: Record<string, unknown>): { instructions: string; messages: unknown; tools: unknown } {
  if (provider === 'anthropic') {
    return { instructions: body.system as string, messages: body.messages, tools: body.tools };
  }

  const request = (body.generateContentRequest ?? body) as Record<string, unknown>;
  const system = request.systemInstruction as { parts: { text: string }[] };
  return { instructions: system.parts.map(part => part.text).join(''), messages: request.contents, tools: request.tools ?? [] };
}
