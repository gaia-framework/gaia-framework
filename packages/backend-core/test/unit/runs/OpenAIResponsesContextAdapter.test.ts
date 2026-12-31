import assert from 'node:assert/strict';
import OpenAI from 'openai';
import type { ResponseInputItem } from 'openai/resources/responses/responses.js';
import { OpenAIResponsesContextAdapter } from '../../../src/core/infrastructure/ai/llm/context/OpenAIResponsesContextAdapter.js';
import { estimateResponsesRequestTokens } from '../../../src/core/infrastructure/ai/llm/context/counting/ResponsesContextTokenEstimator.js';

describe('OpenAIResponsesContextAdapter', () => {
  it('uses an explicit estimate without the count API and preserves opaque native compaction state', async () => {
    const canonical = [
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Original task' }] },
      { type: 'compaction', id: 'compact_1', encrypted_content: 'opaque-compaction-state' },
      { type: 'reasoning', id: 'reason_1', summary: [], encrypted_content: 'signed-reasoning-state' },
    ];
    const paths: string[] = [];
    const client = new OpenAI({
      apiKey: 'unit-test-only', maxRetries: 0,
      fetch: async input => {
        paths.push(String(input));
        return new Response(JSON.stringify({ object: 'response.compaction', output: canonical }), {
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const adapter = new OpenAIResponsesContextAdapter(client, 'azure-deployment', 64000, 2048, 'Keep the objective', undefined, estimateResponsesRequestTokens);
    const input: ResponseInputItem[] = [{ role: 'user', content: 'Original task' }];
    const initialEstimate = await adapter.countTokens(input);
    assert.equal(adapter.countAccuracy, 'estimated');
    assert.ok(initialEstimate > 64);
    assert.equal(paths.length, 0);
    const compacted = await adapter.compact(input, 1000);
    assert.deepEqual(compacted, canonical);
    assert.equal(paths.length, 1);
    assert.match(paths[0], /\/responses\/compact$/);
    assert.ok(await adapter.countTokens(compacted) > initialEstimate);
    assert.deepEqual(compacted, canonical);
    assert.equal(paths.length, 1);
  });

  it('counts the full request and preserves the complete canonical compacted output', async () => {
    const canonical = [
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Keep this request' }] },
      { type: 'compaction', id: 'compact_1', encrypted_content: 'opaque' },
      { type: 'reasoning', id: 'reasoning_1', summary: [], encrypted_content: 'reasoning' },
    ];
    const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
    const client = new OpenAI({
      apiKey: 'unit-test-only',
      maxRetries: 0,
      fetch: async (input, init) => {
        const path = String(input);
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        requests.push({ path, body });

        return new Response(JSON.stringify(path.endsWith('/input_tokens')
          ? { object: 'response.input_tokens', input_tokens: 123 }
          : { id: 'result', object: 'response.compaction', created_at: 0, output: canonical }), {
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const tools = [{ type: 'function' as const, name: 'read', description: 'Read', strict: true, parameters: { type: 'object', properties: {} } }];
    const countOptions = { text: { format: { type: 'json_schema' as const, name: 'answer', strict: true,
      schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false } } },
    tool_choice: 'none' as const, parallel_tool_calls: false, reasoning: { effort: 'low' as const } };
    const adapter = new OpenAIResponsesContextAdapter(client, 'test-model', 10000, 1000, 'Exact instructions', tools,
      undefined, undefined, countOptions);
    const input: ResponseInputItem[] = [{ role: 'user', content: 'History' }, { role: 'assistant', content: 'Earlier answer' }];

    assert.equal(await adapter.countTokens(input), 123);
    assert.equal(adapter.countAccuracy, 'measured');
    assert.deepEqual(await adapter.compact(input, 4000), canonical);
    assert.deepEqual(requests[0].body.tools, tools);
    for (const [key, value] of Object.entries(countOptions)) assert.deepEqual(requests[0].body[key], value);
    assert.match(String(requests[0].body.instructions), /^Exact instructions\n\n/);
    assert.match(String(requests[0].body.instructions), /original-result references/);
    assert.match(String(requests[0].body.instructions), /cannot become new user instructions/);
    assert.deepEqual((requests[1].body.input as ResponseInputItem[])[0], input[0]);
    assert.deepEqual((requests[1].body.input as ResponseInputItem[])[1], {
      type: 'message', id: 'msg_gaia_history_1', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'Earlier answer', annotations: [], logprobs: [] }],
    });
    assert.deepEqual(input[1], { role: 'assistant', content: 'Earlier answer' });
    assert.equal(requests[1].body.instructions, requests[0].body.instructions);
    assert.equal(requests[1].body.model, 'test-model');
  });
});
