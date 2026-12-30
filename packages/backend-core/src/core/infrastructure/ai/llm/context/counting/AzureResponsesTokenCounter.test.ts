import assert from 'node:assert/strict';
import { APIConnectionError, APIConnectionTimeoutError, APIUserAbortError } from 'openai';
import { encoding_for_model } from 'tiktoken';
import { createAzureResponsesTokenCounter } from './AzureResponsesTokenCounter.js';
import { estimateResponsesRequestTokens } from './ResponsesContextTokenEstimator.js';
import type { ResponsesTokenCountRequest } from '../OpenAIResponsesContextAdapter.js';

const request: ResponsesTokenCountRequest = {
  model: 'arbitrary-deployment', instructions: 'Preserve the original objective.',
  input: [{ role: 'user', content: 'A useful sentence with Unicode 界🙂 and literal <|endoftext|>. '.repeat(500) }],
  tools: [{ type: 'function', name: 'lookup', description: 'Find evidence', strict: true,
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false } }],
  text: { format: { type: 'json_schema', name: 'answer', strict: true,
    schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false } } },
};
const unsupported = () => { throw Object.assign(new Error('This model is not supported by Responses API.'), { status: 400 }); };

describe('Azure Responses token counting', () => {
  it('prefers the deployment native count, including all request fields and cancellation', async () => {
    const signal = new AbortController().signal;
    const count = await createAzureResponsesTokenCounter('gpt-6.1-sol')(request, signal, async (body, passedSignal) => {
      assert.equal(body, request);
      assert.equal(passedSignal, signal);
      return 1234;
    });
    assert.equal(count, 1234);
  });

  it('repeats only a dropped count with the same request and cancellation signal', async () => {
    const signal = new AbortController().signal;
    const counter = createAzureResponsesTokenCounter('gpt-6.2-sol');
    let calls = 0;
    const count = await counter(request, signal, async (body, passedSignal) => {
      assert.equal(body, request);
      assert.equal(passedSignal, signal);
      if (++calls === 1) throw new APIConnectionError({ cause: new TypeError('fetch failed') });
      return 42;
    });
    assert.equal(calls, 2);
    assert.equal(count, 42);
  });

  it('estimates only after the retry explicitly reports unsupported counting', async () => {
    const counter = createAzureResponsesTokenCounter('gpt-6.2-sol');
    let calls = 0;
    const count = async () => {
      if (++calls === 1) throw new APIConnectionTimeoutError();
      return unsupported();
    };
    const estimate = estimateResponsesRequestTokens(request);
    assert.equal(await counter(request, undefined, count), estimate);
    assert.equal(await counter(request, undefined, count), estimate);
    assert.equal(calls, 2);
  });

  it('propagates a second connection failure without disabling later native counts', async () => {
    const counter = createAzureResponsesTokenCounter('gpt-6.2-sol');
    const failure = new APIConnectionTimeoutError();
    let calls = 0;
    await assert.rejects(async () => counter(request, undefined, async () => {
      calls++;
      throw failure;
    }), failure);
    assert.equal(calls, 2);
    assert.equal(await counter(request, undefined, async () => 19), 19);
  });

  it('does not repeat an aborted count or a request cancelled during a connection failure', async () => {
    const counter = createAzureResponsesTokenCounter('gpt-6.2-sol');
    const controller = new AbortController();
    let calls = 0;
    await assert.rejects(async () => counter(request, undefined, async () => {
      calls++;
      throw new APIUserAbortError();
    }), APIUserAbortError);
    await assert.rejects(async () => counter(request, controller.signal, async () => {
      calls++;
      controller.abort();
      throw new APIConnectionError({});
    }), { name: 'AbortError' });
    assert.equal(calls, 2);
  });

  it('uses the known base model encoding, including Unicode, tools, schemas and literal special-token text', async () => {
    const encoder = encoding_for_model('gpt-4.1');
    try {
      const expected = Math.ceil(encoder.encode_ordinary(JSON.stringify(request)).length * 1.1) + 64;
      const actual = await createAzureResponsesTokenCounter('gpt-4.1')(request, undefined, async () => unsupported());
      assert.equal(actual, expected);
      assert.ok(actual < Buffer.byteLength(JSON.stringify(request)) / 2);
    } finally {
      encoder.free();
    }
  });

  for (const model of [undefined, 'gpt-6.1-sol', 'team-production']) {
    it(`uses the local estimate for an unpublished or absent encoding: ${model}`, async () => {
      assert.equal(await createAzureResponsesTokenCounter(model)(request, undefined, async () => unsupported()),
        estimateResponsesRequestTokens(request));
    });
  }

  it('remembers explicit unsupported capability only within the same counter', async () => {
    let calls = 0;
    const provider = async () => { calls++; return unsupported(); };
    const counter = createAzureResponsesTokenCounter('gpt-4.1');
    await counter(request, undefined, provider);
    await counter(request, undefined, provider);
    assert.equal(calls, 1);
    await createAzureResponsesTokenCounter('gpt-4.1')(request, undefined, provider);
    assert.equal(calls, 2);
  });

  it('uses the published upstream GPT-5 family mapping for newer catalog versions', async () => {
    assert.equal(await createAzureResponsesTokenCounter('gpt-5.4')(request, undefined, async () => unsupported()),
      await createAzureResponsesTokenCounter('gpt-5')(request, undefined, async () => unsupported()));
  });

  for (const status of [400, 401, 403, 404, 429, 500]) {
    it(`propagates non-capability HTTP ${status} without poisoning later counts`, async () => {
      const error = Object.assign(new Error('Invalid request or unavailable service'), { status });
      const counter = createAzureResponsesTokenCounter('gpt-4.1');
      let calls = 0;
      await assert.rejects(async () => counter(request, undefined, async () => { calls++; throw error; }), error);
      assert.equal(calls, 1);
      assert.equal(await counter(request, undefined, async () => 17), 17);
    });
  }

  it('rejects invalid native counts and cancellation rather than estimating', async () => {
    const counter = createAzureResponsesTokenCounter('gpt-4.1');
    await assert.rejects(async () => counter(request, undefined, async () => NaN));
    const controller = new AbortController();
    await assert.rejects(async () => counter(request, controller.signal, async () => {
      controller.abort(); return 10;
    }), { name: 'AbortError' });
  });

  it('counts media natively, but refuses uncountable local media and preserves opaque-state fallback', async () => {
    const media: ResponsesTokenCountRequest = { ...request, input: [{ role: 'user', content: [
      { type: 'input_image', image_url: 'https://example.invalid/image.png', detail: 'high' },
    ] }] };
    assert.equal(await createAzureResponsesTokenCounter('gpt-4.1')(media, undefined, async () => 1200), 1200);
    await assert.rejects(async () => createAzureResponsesTokenCounter('gpt-4.1')(media, undefined, async () => unsupported()));
    const opaque: ResponsesTokenCountRequest = { ...request, input: [
      { type: 'reasoning', id: 'reasoning-1', summary: [], encrypted_content: 'opaque'.repeat(1000) },
    ] };
    assert.equal(await createAzureResponsesTokenCounter('gpt-4.1')(opaque, undefined, async () => unsupported()),
      estimateResponsesRequestTokens(opaque));
  });

  it('uses substantially more of a million-token model window than the byte fallback for large text', async () => {
    const large: ResponsesTokenCountRequest = { ...request,
      input: [{ role: 'user', content: 'Independent worker result with useful details. '.repeat(30_000) }] };
    const count = await createAzureResponsesTokenCounter('gpt-4.1')(large, undefined, async () => unsupported());
    assert.ok(Buffer.byteLength(JSON.stringify(large)) > 1_000_000);
    assert.ok(count < (1_000_000 - 8192) * 0.75);
  });
});
