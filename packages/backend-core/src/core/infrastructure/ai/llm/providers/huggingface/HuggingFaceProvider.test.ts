import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { HF_ROUTER_URL, HuggingFaceCatalog, parseHuggingFaceCatalog } from './HuggingFaceCatalog.js';
import { HuggingFaceLLMProvider } from './HuggingFaceLLMProvider.js';
import { huggingFaceRequest, huggingFaceStream, validateHuggingFaceResponse } from './HuggingFaceResponses.js';
import type { Responses } from 'openai/resources/responses/responses.js';

const model = {
  id: 'publisher/model', architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
  providers: [
    { provider: 'first', status: 'live', supports_tools: true, context_length: 8192, max_completion_tokens: 1024 },
    { provider: 'second', status: 'live', supports_tools: false, context_length: 4096 },
    { provider: 'offline', status: 'staging' },
  ],
};

describe('Hugging Face Inference Providers', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  it('pins live routes and retains each providerâ€™s tool support and token limits', () => {
    const rows = parseHuggingFaceCatalog({ data: [
      model,
      model,
      {},
      { ...model, architecture: { input_modalities: ['text'], output_modalities: ['image'] } }
    ] });

    assert.deepEqual(rows.map(row => row.id), ['huggingface/first/publisher/model', 'huggingface/second/publisher/model']);
    assert.deepEqual(rows.map(row => row.providerModel), ['publisher/model:first', 'publisher/model:second']);
    assert.deepEqual(rows.map(row => row.supportsTools), [true, false]);
    assert.deepEqual(rows.map(row => row.maxContextLength), [8192, 4096]);
    assert.equal(rows[0].maxOutputTokens, 1024);
    assert.deepEqual(rows[0].inputModalities, ['text', 'image']);
  });

  it('coalesces public discovery and retains the last catalog during a transient outage', async () => {
    const now = sandbox.stub(Date, 'now').returns(0);
    const upstream = sandbox.stub(globalThis, 'fetch');
    upstream.onFirstCall().resolves(Response.json({ data: [model] }));
    upstream.onSecondCall().resolves(new Response(null, { status: 503 }));
    const catalog = new HuggingFaceCatalog();

    const [first, second] = await Promise.all([catalog.list(), catalog.list()]);

    assert.equal(first, second);
    assert.equal(upstream.callCount, 1);
    assert.equal(upstream.firstCall.args[0], HF_ROUTER_URL + '/models');
    assert.equal(upstream.firstCall.args[1]?.headers, undefined);

    now.returns(300_000);

    assert.equal(await catalog.list(), first);
    assert.equal(await catalog.list(), first);
    assert.equal(upstream.callCount, 2);
  });

  it('rejects images on a text-only route before sending an inference request', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    config.getOptionalString.returns('test-token');
    const upstream = sandbox.stub(globalThis, 'fetch').resolves(Response.json({ data: [{
      ...model, architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    }] }));
    const provider = new HuggingFaceLLMProvider(config, null!, null!, null!, null!);

    await assert.rejects(provider.getResponse({ model: 'huggingface/first/publisher/model', userId: 'test',
      messages: [{
        role: 'user',
        content: [{ type: 'image', url: 'data:image/png;base64,AAAA' }]
      }] }), { code: 'unsupported_media_input' });
    assert.equal(upstream.callCount, 1);
  });

  it('keeps local function tools and omits tool controls for ordinary text requests', () => {
    const tool = { type: 'function' as const, name: 'weather', parameters: { type: 'object' }, strict: false };
    const request = { model: 'publisher/model:first', input: 'weather?', store: false, tool_choice: 'auto' as const };

    assert.deepEqual(huggingFaceRequest({ ...request, tools: [tool, { type: 'web_search' }] }).tools, [tool]);
    assert.equal(huggingFaceRequest(request).tool_choice, undefined);
  });

  it('treats a billing failure inside HTTP 200 as a failure in buffered and streamed replies', async () => {
    const response = {
      status: 'failed',
      error: { code: 'server_error', message: '402 "Purchase pre-paid credits"' }
    } as Responses.Response;

    assert.throws(() => validateHuggingFaceResponse(response), { code: 'provider_access_denied', statusCode: 402 });
    async function* events(): AsyncGenerator<Responses.ResponseStreamEvent> {
      yield { type: 'response.failed', response, sequence_number: 2 };
    }

    await assert.rejects(huggingFaceStream(events()).next(), { code: 'provider_access_denied' });
    async function* empty(): AsyncGenerator<Responses.ResponseStreamEvent> {}

    await assert.rejects(huggingFaceStream(empty()).next(), { code: 'llm_response_incomplete' });
  });
});
