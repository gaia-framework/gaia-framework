import assert from 'node:assert/strict';
import type { ResponsesTokenCountRequest } from '../../../src/core/infrastructure/ai/llm/context/OpenAIResponsesContextAdapter.js';
import { estimateResponsesRequestTokens } from '../../../src/core/infrastructure/ai/llm/context/counting/ResponsesContextTokenEstimator.js';

describe('ResponsesContextTokenEstimator', () => {
  const request: ResponsesTokenCountRequest = {
    model: 'azure-deployment', instructions: 'Preserve café and 東京',
    tools: [{ type: 'function', name: 'read', strict: true, parameters: { type: 'object', properties: {} } }],
    input: [{ role: 'user', content: 'Task' }],
  };

  it('estimates ordinary text even without a model mapping', () => {
    const count = estimateResponsesRequestTokens({
      ...request, input: [{ role: 'user', content: ' token'.repeat(4100) }],
    });
    assert.ok(count > 4100 && count < 5000);
  });

  it('counts UTF-8 bytes of instructions, tools and the entire unchanged native window', () => {
    const input: ResponsesTokenCountRequest = {
      ...request,
      input: [...request.input,
        { type: 'compaction', id: 'compact_1', encrypted_content: 'opaque-compaction-state' },
        { type: 'reasoning', id: 'reason_1', summary: [], encrypted_content: 'opaque-signed-reasoning' },
      ],
    };
    const before = JSON.stringify(input);
    assert.equal(estimateResponsesRequestTokens(input), Buffer.byteLength(before, 'utf8') + 64);
    assert.equal(JSON.stringify(input), before);
    assert.ok(estimateResponsesRequestTokens(input) > estimateResponsesRequestTokens(request));
  });

  for (const type of ['input_image', 'input_file', 'input_audio', 'input_video', 'image_generation_call', 'output_audio', 'computer_screenshot', 'item_reference']) {
    it(`rejects uncountable ${type} content instead of guessing from reference bytes`, () => {
      const input = { ...request, input: [{ type, image_url: 'https://example.test/image', id: 'reference' }] } as unknown as ResponsesTokenCountRequest;
      assert.throws(() => estimateResponsesRequestTokens(input), /unsupported/);
    });
  }

  it('rejects media nested in tool results and respects cancellation', () => {
    const input = { ...request, input: [{ type: 'function_call_output', call_id: 'call-1', output: [{ type: 'input_image', image_url: 'https://example.test/image' }] }] } as unknown as ResponsesTokenCountRequest;
    assert.throws(() => estimateResponsesRequestTokens(input), /unsupported/);
    const controller = new AbortController();
    controller.abort(new Error('cancelled-by-owner'));
    assert.throws(() => estimateResponsesRequestTokens(request, controller.signal), /cancelled-by-owner/);
  });
});
