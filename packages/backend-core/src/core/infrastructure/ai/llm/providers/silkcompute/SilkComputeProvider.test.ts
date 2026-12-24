import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { Responses } from 'openai/resources/responses/responses.js';
import { AIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import { SilkComputeLLMProvider } from './SilkComputeLLMProvider.js';
import { OpenAIResponsesApiService } from '../openai/responses/OpenAIResponsesApiService.js';
import { DefaultChatMessageTransformer } from '../../../../transformers/default/DefaultChatMessageTransformer.js';
import { OpenAIResponsesApiMessageMapper } from '../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';
import { ResponsesApiStreamService } from '../../../../services/chat/ResponsesApiStreamService.js';

const id = 'glm-5.4-uncensored';
const options = {
  model: 'silkcompute/' + id,
  userId: 'user',
  messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Hello' }] }],
};

function setup(enabled = true, key = 'fixture') {
  const config = sinon.createStubInstance(ConfigService);
  config.getOptionalBoolean.withArgs('ai.llm.providers.silkcompute.enabled').returns(enabled);
  config.getOptionalString.withArgs('ai.llm.providers.silkcompute.apiKey').returns(key);
  config.getOptionalString.withArgs('ai.llm.providers.silkcompute.apiUrl').returns('https://silk.test/');
  const responses = sinon.createStubInstance(OpenAIResponsesApiService);
  const streams = sinon.createStubInstance(ResponsesApiStreamService);
  const provider = new SilkComputeLLMProvider(
    config, responses, streams, new OpenAIResponsesApiMessageMapper(), new DefaultChatMessageTransformer(),
  );
  return { provider, responses, streams };
}

describe('Silk Compute Responses', () => {
  afterEach(() => sinon.restore());

  it('keeps missing credentials and disabled providers offline', async () => {
    const fetch = sinon.stub(globalThis, 'fetch');
    assert.deepEqual(await setup(false).provider.getModels(), []);
    assert.deepEqual(await setup(true, ' ').provider.getModels(), []);
    sinon.assert.notCalled(fetch);
  });

  it('rejects unavailable models and images on text-only models before inference', async () => {
    const { provider, responses } = setup();
    const fetch = sinon.stub(globalThis, 'fetch').resolves(Response.json({ data: [
      { id: 'glm-5.3-uncensored', context_length: 1048576, max_completion_tokens: 131072 },
    ] }));
    await assert.rejects(provider.getResponse(options), { code: 'provider_model_unavailable' });
    await assert.rejects(provider.getResponse({
      ...options,
      model: 'silkcompute/glm-5.3-uncensored',
      messages: [{ role: 'user', content: [{ type: 'image', url: 'data:image/png;base64,abc' }] }],
    }), { code: 'unsupported_media_input' });
    sinon.assert.calledOnce(fetch);
    sinon.assert.notCalled(responses.getResponseEvents);
  });

  it('keeps native reasoning for replay and displays reasoning in both response modes', async () => {
    const { provider, responses, streams } = setup();
    const fetch = sinon.stub(globalThis, 'fetch').resolves(Response.json({ data: [
      { id, reasoning_efforts: ['low', 'high', 'max'], context_length: 1048576, max_completion_tokens: 131072 },
    ] }));
    responses.getResponseEvents.callsFake(async function* () { yield* []; });
    streams.getResponseStream.callsFake(async function* () { yield* []; });
    await provider.getResponseEvents(options).next();
    await provider.getResponseStream(options).next();
    assert.equal(fetch.firstCall.args[0], 'https://silk.test/models');
    const transport = responses.getResponseEvents.firstCall.args[1]!;
    assert.equal(transport.baseURL, 'https://silk.test');
    assert.equal(transport.maxRetries, 0);
    const denied = transport.normalizeError!({ status: 402 });
    assert.ok(denied instanceof AIExecutionFailure);
    assert.equal(denied.code, 'provider_access_denied');
    const reasoning: Responses.ResponseReasoningItem = {
      id: 'reasoning', type: 'reasoning', summary: [], content: [{ type: 'reasoning_text', text: 'Checking' }],
    };
    assert.deepEqual(transport.displayOutput!([reasoning]), [{
      ...reasoning, summary: [{ type: 'summary_text', text: 'Checking' }],
    }]);
    assert.deepEqual(reasoning.summary, []);
    const request = transport.requestPolicy!({
      model: id, store: true, previous_response_id: 'old', input: [reasoning],
      reasoning: { effort: 'high' }, tools: [{ type: 'web_search' }],
    });
    assert.equal(request.store, false);
    assert.equal(request.previous_response_id, undefined);
    assert.equal(request.tools, undefined);
    assert.deepEqual(request.reasoning, { effort: 'high' });
    assert.deepEqual(request.input, [reasoning]);

    const details = { item_id: 'reasoning', output_index: 0, content_index: 1, sequence_number: 1 };
    async function* source(): AsyncGenerator<Responses.ResponseStreamEvent> {
      yield { ...details, type: 'response.reasoning_text.delta', delta: 'Checking' };
      yield { ...details, type: 'response.reasoning_text.done', text: 'Checking' };
    }
    responses.getResponseStream.resolves(source());
    const createStream = streams.getResponseStream.firstCall.args[0];
    const events = await createStream(streams.getResponseStream.firstCall.args[1]);
    const iterator = events[Symbol.asyncIterator]();
    assert.equal((await iterator.next()).value.type, 'response.reasoning_summary_text.delta');
    const completed = (await iterator.next()).value;
    assert.equal(completed.type, 'response.reasoning_summary_text.done');
    assert.equal(completed.summary_index, 1);
    await assert.rejects(iterator.next(), { code: 'llm_response_incomplete' });
  });
});
