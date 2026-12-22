import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { TogetherCatalog } from './TogetherCatalog.js';
import { OpenAIResponsesApiService } from '../openai/responses/OpenAIResponsesApiService.js';
import { ResponsesApiStreamService } from '../../../../services/chat/ResponsesApiStreamService.js';
import { OpenAIResponsesApiMessageMapper } from '../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';
import { DefaultChatMessageTransformer } from '../../../../transformers/default/DefaultChatMessageTransformer.js';
import { hasToolCoordinator } from "../../../../../domain/services/runs/RunToolApprovalProviderCapability.js";
import { TogetherLLMProvider, togetherResponsesRequest } from './TogetherLLMProvider.js';

describe('Together AI serverless chat', () => {
  afterEach(() => sinon.restore());

  it('does not call discovery when disabled and limits discovery to documented Responses routes', async () => {
    const config = sinon.createStubInstance(ConfigService);
    const fetch = sinon.stub(globalThis, 'fetch').resolves(Response.json([
      { id: 'zai-org/GLM-5.3-Flash', type: 'chat', display_name: 'GLM 5.3 Flash', context_length: 100_000 },
      { id: 'another/chat', type: 'chat', display_name: 'Other Chat', context_length: 100_000 },
      { id: 'moonshotai/Kimi-K3.1-Pro', type: 'embedding', display_name: 'Wrong modality', context_length: 100_000 },
    ]));
    const catalog = new TogetherCatalog(config);

    assert.deepEqual(await catalog.getModels(), []);
    sinon.assert.notCalled(fetch);

    config.getOptionalBoolean.returns(true);
    config.getOptionalString.returns('fixture-key');

    const [models, same] = await Promise.all([catalog.getModels(), catalog.getModels()]);

    assert.equal(models, same);
    assert.deepEqual(models.map(item => item.id), ['togetherai/zai-org/GLM-5.3-Flash']);
    assert.equal(models[0].defaultSettings?.maxTokens, undefined);
    sinon.assert.calledOnce(fetch);
  });

  it('routes approval-gated tools through the built-in coordinator', () => {
    const provider = new TogetherLLMProvider(
      sinon.createStubInstance(ConfigService), sinon.createStubInstance(TogetherCatalog),
      sinon.createStubInstance(OpenAIResponsesApiService), sinon.createStubInstance(ResponsesApiStreamService),
      sinon.createStubInstance(OpenAIResponsesApiMessageMapper), sinon.createStubInstance(DefaultChatMessageTransformer),
    );

    assert.equal(hasToolCoordinator(provider), true);
  });

  it('sends stateless tool output with the connection-specific function policy', () => {
    const request = togetherResponsesRequest({
      model: 'zai-org/GLM-5.3-Flash', previous_response_id: 'stored',
      input: [{ type: 'function_call_output', call_id: 'call_test', output: 'marker' }],
      tools: [{ type: 'function', name: 'lookup', strict: true, parameters: { type: 'object' } }],
      max_output_tokens: 2048, parallel_tool_calls: true,
    });

    assert.equal(request.store, false);
    assert.equal(request.previous_response_id, undefined);
    assert.equal(request.tools?.[0].type === 'function' && request.tools[0].strict, false);
    assert.deepEqual(request.input, [{ type: 'function_call_output', call_id: 'call_test', output: 'marker' }]);
    assert.equal(request.max_output_tokens, 2048);
    assert.throws(() => togetherResponsesRequest({
      model: 'zai-org/GLM-5.3-Flash', input: 'Test', tools: [{ type: 'image_generation' }],
    }));
  });
});
