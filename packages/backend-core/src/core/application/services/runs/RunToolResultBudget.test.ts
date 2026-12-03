import assert from 'node:assert/strict';
import { encoding_for_model } from 'tiktoken';
import type { RunContextAdapter } from '../../../domain/ports/ai/llm/RunContextAdapter.js';
import type { RetainedRunToolResult } from '../../../domain/services/runs/RunToolResultContext.js';
import { boundRunToolResult } from '../../../domain/services/runs/RunToolResultContext.js';
import { chatToolResultProjector } from '../../../infrastructure/ai/llm/context/codecs/RunToolResultCodecs.js';
import { RunToolResultBudget } from './RunToolResultBudget.js';
import type { ResponseInputItem } from 'openai/resources/responses/responses.js';
import { responsesToolResultProjector } from '../../../infrastructure/ai/llm/context/codecs/RunToolResultCodecs.js';
import { createAzureResponsesTokenCounter } from '../../../infrastructure/ai/llm/context/counting/AzureResponsesTokenCounter.js';

type Message = { role: string; content: string; tool_call_id?: string };
const settings = { mode: 'auto' as const };
const budget = new RunToolResultBudget();

function result(index: number, value: RetainedRunToolResult['value'], toolName = 'subagent_wait'): RetainedRunToolResult {
  return { reference: { runId: 'run', checkpointId: 'checkpoint', providerCallId: `call-${index}` }, toolName, value };
}

function messages(results: RetainedRunToolResult[], history = 'Original requirements'): Message[] {
  return [{ role: 'user', content: history }, ...results.map(result => ({
    role: 'tool', tool_call_id: result.reference.providerCallId,
    content: JSON.stringify(boundRunToolResult(result.value, result.reference)),
  }))];
}

function adapter(window = 100_000, reserve = 1000): RunContextAdapter<Message> {
  return {
    contextWindowTokens: window, reservedOutputTokens: reserve,
    toolResults: chatToolResultProjector<Message>(),
    // Synthetic exact counter also includes instructions/tools outside input items.
    countTokens: async items => JSON.stringify(items).length + 1000,
    compact: async items => [...items],
  };
}

describe('Run tool result budget', () => {
  it('keeps a megabyte-scale complete result within a known-model million-token budget', async () => {
    const retained = result(1, 'Independent worker result with useful details. '.repeat(30_000));
    const count = createAzureResponsesTokenCounter('gpt-5.4');
    const input: ResponseInputItem[] = [
      { type: 'function_call', call_id: 'call-1', name: 'subagent_wait', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call-1', output: JSON.stringify(boundRunToolResult(retained.value, retained.reference)) },
    ];
    const counter: RunContextAdapter<ResponseInputItem> = {
      contextWindowTokens: 1_000_000, reservedOutputTokens: 8192, toolResults: responsesToolResultProjector,
      countTokens: async items => count({ model: 'deployment', input: [...items], instructions: 'Preserve evidence' },
        undefined, async () => { throw Object.assign(new Error('This model is not supported by Responses API.'), { status: 400 }); }),
      compact: async items => [...items],
    };
    const { items: prepared } = await budget.prepare(input, [retained], settings, counter);
    const output = prepared[1];
    assert(output.type === 'function_call_output' && typeof output.output === 'string');
    assert.equal(output.output, retained.value);
    assert.ok(Buffer.byteLength(output.output, 'utf8') > 1_000_000);
    assert.ok(await counter.countTokens(prepared) < (1_000_000 - 8192) * 0.75);
  });

  it('keeps tiny complete outputs when references alone exceed the provider budget', async () => {
    const results = [...Array.from({ length: 99 }, (_, index) => result(index, true)), result(99, 'x'.repeat(60_000))];
    const counter = adapter(20_000, 1000);
    const { items: prepared } = await budget.prepare(messages(results), results, settings, counter);

    assert.ok(await counter.countTokens(prepared) < (20_000 - 1000) * 0.75);
    assert.ok(prepared.slice(1, 100).every(message => JSON.parse(message.content) === true));
    assert.equal(JSON.parse(prepared[100].content).truncated, true);
  });

  it('reduces an over-budget fallback even when no single replacement covers its deficit', async () => {
    const results = [...Array.from({ length: 99 }, (_, index) => result(index, true)), result(99, 'x'.repeat(60_000))];
    const { items: prepared } = await budget.prepare(messages(results), results, settings,
      { ...adapter(), contextWindowTokens: undefined });
    const outputs = prepared.slice(1).map(message => JSON.parse(message.content));

    assert.ok(JSON.stringify(outputs).length < 32_768);
    assert.ok(outputs.slice(0, 99).every(value => value === true));
    assert.equal(outputs[99].truncated, true);
  });

  it('inlines a complete result larger than32K when the complete request fits', async () => {
    const results = [result(1, 'large output '.repeat(4000))];
    const original = structuredClone(results);
    const input = messages(results);
    const { items: prepared } = await budget.prepare(input, results, settings, adapter());

    assert.equal(JSON.parse(prepared[1].content), results[0].value);
    assert.match(input[1].content, /truncated/);
    assert.deepEqual(results, original);
  });

  it('budgets eight individually fitting worker results as one request', async () => {
    const results = Array.from({ length: 8 }, (_, index) => result(index, String(index).repeat(12_000)));
    const counter = adapter(50_000, 4000);
    const { items: prepared } = await budget.prepare(messages(results), results, settings, counter);

    assert.ok(await counter.countTokens(prepared) < (50_000 - 4000) * 0.75);
    assert.equal(prepared.length, 9);
    assert.ok(prepared.slice(1).some(message => typeof JSON.parse(message.content) === 'string'));
    assert.ok(prepared.slice(1).some(message => JSON.parse(message.content).truncated));
    assert.deepEqual(prepared.map(message => message.tool_call_id), messages(results).map(message => message.tool_call_id));
  });

  it('uses the smaller configured window and reserves output, instructions and existing history', async () => {
    const results = [result(1, 'x'.repeat(36_000))];
    const counter = adapter(100_000, 8000);
    const { items: prepared } = await budget.prepare(messages(results, 'history'.repeat(1000)), results,
      { ...settings, contextWindowTokens: 32_000 }, counter);

    assert.equal(JSON.parse(prepared[1].content).truncated, true);
    assert.ok(await counter.countTokens(prepared) < (32_000 - 8000) * 0.75);
    assert.equal(prepared[0].content, 'history'.repeat(1000));
  });

  it('uses the actual tokenizer with Unicode and escaped JSON rather than characters per token', async () => {
    const encoder = encoding_for_model('gpt-4o');
    try {
      const results = [result(1, 'ç•ŒðŸ™‚\\"\n'.repeat(8000))];
      const counter = { ...adapter(24_000, 2000), countTokens: async (items: readonly Message[]) =>
        encoder.encode(JSON.stringify({ instructions: 'requirements', tools: [{ name: 'read', parameters: {} }], items })).length };
      const { items: prepared } = await budget.prepare(messages(results), results, settings, counter);

      assert.ok(await counter.countTokens(prepared) < 16_500);
      const output = JSON.parse(prepared[1].content);
      assert.ok(output.truncated);
      assert.ok(!/[\uD800-\uDBFF]$/.test(output.preview));
      assert.equal(output.reference.providerCallId, 'call-1');
    } finally {
      encoder.free();
    }
  });

  for (const unavailable of ['window', 'error', 'NaN', 'negative'] as const) {
    it(`uses a joint conservative fallback for unavailable counting: ${unavailable}`, async () => {
      const results = Array.from({ length: 8 }, (_, index) => result(index, 'x'.repeat(20_000)));
      const counter = adapter();
      const failing = { ...counter,
        contextWindowTokens: unavailable === 'window' ? undefined : counter.contextWindowTokens,
        countTokens: async () => {
          if (unavailable === 'error') throw new Error('counter unavailable');
          return unavailable === 'NaN' ? Number.NaN : -1;
        },
      };
      const { items: prepared } = await budget.prepare(messages(results), results, settings, failing);
      const values = prepared.slice(1).map(message => JSON.parse(message.content));

      assert.ok(JSON.stringify(values).length <= 32_768);
      assert.equal(values.length, 8);
      assert.ok(values.some(value => value.truncated));
    });
  }

  it('never swallows cancellation or authentication failures as counter fallback', async () => {
    const results = [result(1, 'x'.repeat(40_000))];
    const controller = new AbortController();
    const cancelled = { ...adapter(), countTokens: async () => { controller.abort(); throw new Error('interrupted'); } };

    await assert.rejects(budget.prepare(messages(results), results, settings, cancelled, controller.signal), { name: 'AbortError' });
    const denied = Object.assign(new Error('denied'), { status: 403 });
    await assert.rejects(budget.prepare(messages(results), results, settings,
      { ...adapter(), countTokens: async () => { throw denied; } }), error => error === denied);
  });

  it('does not inline at the exact compaction boundary', async () => {
    const results = [result(1, 'x'.repeat(40_000))];
    const counter = { ...adapter(80_000, 0), countTokens: async (items: readonly Message[]) =>
      typeof JSON.parse(items[1].content) === 'string' ? 60_000 : 5000 };
    const { items: prepared } = await budget.prepare(messages(results), results, settings, counter);

    assert.equal(JSON.parse(prepared[1].content).truncated, true);
  });

  it('rebuilds the joint fallback if counting fails partway through selection', async () => {
    const results = Array.from({ length: 8 }, (_, index) => result(index, 'x'.repeat(20_000)));
    let counts = 0;
    const counter = { ...adapter(40_000), countTokens: async (items: readonly Message[]) => {
      if (++counts === 4) throw new Error('count service disconnected');
      return JSON.stringify(items).length;
    } };
    const { items: prepared } = await budget.prepare(messages(results), results, settings, counter);
    const values = prepared.slice(1).map(message => JSON.parse(message.content));

    assert.equal(counts, 4);
    assert.ok(JSON.stringify(values).length <= 32_768);
    assert.equal(values.length, 8);
  });

  it('keeps requested result pages readable instead of recursively replacing them', async () => {
    const results = [result(1, 'page'.repeat(2000), 'run_tool_result_read'), result(2, 'x'.repeat(40_000))];
    const { items: prepared } = await budget.prepare(messages(results), results, settings, adapter(16_000, 1000));

    assert.equal(JSON.parse(prepared[1].content), results[0].value);
    assert.equal(JSON.parse(prepared[2].content).truncated, true);
  });

  it('preserves overlarge history for normal compaction or recoverable rejection', async () => {
    const results = [result(1, 'x'.repeat(40_000))];
    const { items: prepared } = await budget.prepare(messages(results, 'history'.repeat(10_000)), results, settings, adapter(8000));

    assert.equal(prepared[0].content, 'history'.repeat(10_000));
    assert.equal(JSON.parse(prepared[1].content).preview, '');
  });

  it('does not expand unregistered references or unrelated tool output', async () => {
    const input = messages([result(1, 'x'.repeat(40_000))]);
    const prepared = await budget.prepare(input, [result(2, 'foreign')], settings, adapter());
    assert.deepEqual(prepared, { items: input });
  });
});
