import assert from 'node:assert/strict';
import { countDenseTaskState, PortableWindowBudget } from '../../../acceptance/runs/PortableModelWindowProviders.ts';
import { CONTEXT_SUMMARY_INSTRUCTIONS } from '../../../../build/src/core/infrastructure/ai/llm/context/PortableContextAdapter.js';
import { denseRetentionFacts } from '../../../acceptance/runs/DensePortableRetentionScenario.ts';

describe('Portable model-window paid wire budget', () => {
  it('enforces independently bounded stress summary and count ceilings before transport', async () => {
    let sent = 0;
    const budget = new PortableWindowBudget(async () => undefined, async () => {
      sent++;
      return new Response('{"usage":{"input_tokens":100,"output_tokens":20}}');
    }, 4, { maximumCounts: 1, maximumSummaryRequests: 1, maximumSummaryOutputTokens: 8192, maximumInputBytes: 100_000 });
    const summary = (maxTokens: number) => budget.fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', body: JSON.stringify({ system: CONTEXT_SUMMARY_INSTRUCTIONS, max_tokens: maxTokens }),
    });
    await assert.rejects(summary(8193));
    assert.equal(sent, 0);
    await summary(8192);
    await assert.rejects(summary(8192));
    assert.equal(sent, 1);
    const count = () => budget.fetch('https://api.anthropic.com/v1/messages/count_tokens', { method: 'POST', body: '{}' });
    await count();
    await assert.rejects(count());
    assert.equal(sent, 2);
  });

  it('limits an uncompacted control to exactly three possible generation requests', async () => {
    let sent = 0;
    const budget = new PortableWindowBudget(async () => undefined, async () => {
      sent++;
      return new Response('{"usage":{"input_tokens":750000,"output_tokens":1500}}', { status: 200 });
    }, 3);
    const request = () => budget.fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body: '{"max_tokens":4096}' });
    await request();
    await request();
    await request();
    await assert.rejects(request());
    assert.equal(sent, 3);
  });

  it('uses a valid nonempty baseline and requires more than 8192 task tokens after subtraction', async () => {
    const counts: number[] = [15_000, 200];
    const requests: unknown[][] = [];
    const driver = {
      entries: (items: readonly unknown[]) => [...items],
      adapter: { reservedOutputTokens: 4096, countTokens: async (items: readonly unknown[]) => {
        requests.push([...items]);
        assert(!JSON.stringify(items).includes('"text":""'), 'Anthropic rejects empty text blocks');
        return counts.shift()!;
      }, compact: async () => [] },
    };
    assert.equal(await countDenseTaskState(driver, denseRetentionFacts('baseline-test'), AbortSignal.timeout(1000)), 14_800);
    assert.deepEqual(requests[1], [{ role: 'user', text: 'baseline' }]);
    counts.push(8300, 200);
    await assert.rejects(countDenseTaskState(driver, denseRetentionFacts('below-threshold'), AbortSignal.timeout(1000)));
  });

  it('persists the exact request reservation before sending and records actual provider usage', async () => {
    const order: string[] = [];
    const budget = new PortableWindowBudget(async () => { order.push('persist'); }, async () => {
      order.push('send');
      return new Response(JSON.stringify({ usage: { input_tokens: 100, output_tokens: 20 } }), { status: 200 });
    });
    await budget.fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body: JSON.stringify({ max_tokens: 4096 }) });
    assert.deepEqual(order, ['persist', 'send', 'persist']);
    assert.equal(budget.requests.length, 1);
    assert.equal(budget.requests[0].completed, true);
    assert.deepEqual(budget.requests[0].usage, { input_tokens: 100, output_tokens: 20 });
    assert.equal(typeof budget.requests[0].sha256, 'string');
  });

  it('preserves Request bodies for transport and records Google usage metadata', async () => {
    const body = JSON.stringify({ generationConfig: { maxOutputTokens: 4096 } });
    const usage = { promptTokenCount: 100, candidatesTokenCount: 20 };
    const budget = new PortableWindowBudget(() => Promise.resolve(), async input => {
      assert(input instanceof Request);
      assert.equal(await input.text(), body);

      return new Response(JSON.stringify({ usageMetadata: usage, modelVersion: 'gemini-test' }), { status: 200 });
    });

    await budget.fetch(new Request('https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent', {
      method: 'POST', body,
    }));

    assert.deepEqual(budget.requests[0].usage, usage);
    assert.equal(budget.requests[0].modelVersion, 'gemini-test');
    assert.equal(budget.requests[0].completed, true);
  });

  it('allows count responses without generation usage and blocks the fifty-first count before transport', async () => {
    let sent = 0;
    const budget = new PortableWindowBudget(() => Promise.resolve(), () => {
      sent++;
      return Promise.resolve(new Response('{"totalTokens":100}', { status: 200 }));
    });
    const request = () => budget.fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-test:countTokens', {
      method: 'POST', body: '{"contents":[]}',
    });

    for (let index = 0; index < 50; index++) await request();

    await assert.rejects(request());
    assert.equal(sent, 50);
    assert.equal(budget.requests[0].kind, 'count');
    assert.equal(budget.requests[0].maxOutputTokens, undefined);
    assert.equal(budget.requests[0].completed, true);
  });

  it('allows only one model metadata read without persisting a generation reservation', async () => {
    let sent = 0;
    const budget = new PortableWindowBudget(() => Promise.reject(new Error('Metadata has no generation reservation')), () => {
      sent++;
      return Promise.resolve(new Response('{}', { status: 200 }));
    });

    await budget.fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-test');
    await assert.rejects(budget.fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-test'));
    assert.equal(sent, 1);
    assert.equal(budget.requests.length, 0);
  });

  it('blocks over-budget or unexpected requests before transport and keeps HTTP failures without retrying', async () => {
    let sent = 0;
    const budget = new PortableWindowBudget(async () => undefined, async () => {
      sent++;
      return new Response('{}', { status: 429 });
    });
    await assert.rejects(budget.fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body: '{"max_tokens":4097}' }));
    await assert.rejects(budget.fetch('https://example.test/v1/messages', { method: 'POST', body: '{"max_tokens":4096}' }));
    assert.equal(sent, 0);
    await budget.fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body: '{"max_tokens":4096}' });
    assert.equal(sent, 1);
    assert.equal(budget.requests[0].httpStatus, 429);
    assert.equal(budget.requests[0].completed, false);
  });

  it('leaves SSE consumption to the SDK and records its completed streaming usage', async () => {
    const budget = new PortableWindowBudget(async () => undefined, async () => new Response('event: message_start\ndata: {}\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
    const response = await budget.fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body: JSON.stringify({
      system: CONTEXT_SUMMARY_INSTRUCTIONS, stream: true, max_tokens: 65_536,
    }) });
    assert.equal(await response.text(), 'event: message_start\ndata: {}\n\n');
    assert.equal(budget.requests[0].completed, false);
    await budget.completeStreamingSummary({ input_tokens: 750_000, output_tokens: 24_000 }, 'claude-sonnet-4-6');
    assert.equal(budget.requests[0].completed, true);
    assert.deepEqual(budget.requests[0].usage, { input_tokens: 750_000, output_tokens: 24_000 });
  });
});
