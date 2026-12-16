import assert from 'node:assert/strict';
import { get_encoding } from 'tiktoken';
import { estimateTextRequestTokens } from '../../../src/core/infrastructure/ai/llm/context/counting/TextRequestTokenEstimator.js';
import { estimateChatRequestTokens } from '../../../src/core/infrastructure/ai/llm/context/counting/ChatContextTokenEstimator.js';

describe('Verified model text estimates', () => {
  const request = { messages: [{ role: 'user', content: 'Large multilingual 日本語 🦉 text '.repeat(200) }] };

  it('uses the admission tokenizer with framing allowance for unknown model encodings', () => {
    const bytes = Buffer.byteLength(JSON.stringify(request)) + 64;
    const encoder = get_encoding('o200k_base');
    try {
      const expected = Math.ceil(encoder.encode_ordinary(JSON.stringify(request)).length * 1.1) + 64;
      assert.ok(expected < bytes);
      for (const unknown of [undefined, 'gpt-6.1', 'my-azure-deployment', 'claude-sonnet-4', 'llama-3']) {
        assert.equal(estimateTextRequestTokens(request, unknown), expected);
      }
    } finally {
      encoder.free();
    }
  });
  it('includes tool/structured-output schemas and preserves opaque state conservatively', () => {
    const schema = { ...request, tools: [{ name: 'example', description: 'A tool '.repeat(1000) }] };

    assert.ok(estimateTextRequestTokens(schema, 'gpt-4.1') > estimateTextRequestTokens(request, 'gpt-4.1'));

    const opaque = { ...request, input: [{ type: 'compaction', encrypted_content: 'opaque' }] };

    assert.equal(estimateTextRequestTokens(opaque, 'gpt-4.1'), Buffer.byteLength(JSON.stringify(opaque)) + 64);
    assert.equal(estimateTextRequestTokens(opaque), Buffer.byteLength(JSON.stringify(opaque)) + 64);
  });
  it('does not mistake tokenization of encoded media for a full request count', () => {
    assert.throws(() => estimateChatRequestTokens({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } }] }] }, 'gpt-4.1'));
  });
});
