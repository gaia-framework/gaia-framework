import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import OpenAI from 'openai';
import type { Responses } from 'openai/resources/responses/responses.js';
import { MiniMaxLLMProvider } from './MiniMaxLLMProvider.js';
import { miniMaxRequest, miniMaxDisplayOutput, miniMaxStream, validateMiniMaxResponse } from './MiniMaxResponses.js';
import { hasToolCoordinator } from '../../../../../domain/services/runs/RunToolApprovalProviderCapability.js';
import { createRunExecutionSession } from '../../../../../domain/services/runs/RunExecutionSession.test.fixture.js';
import { OpenAIResponsesApiService } from '../openai/responses/OpenAIResponsesApiService.js';
import { WinstonLoggerService } from '../../../../services/logging/WinstonLoggerService.js';
import { ToolProcessor } from '../../../tools/processing/ToolProcessor.js';
import { DefaultToolExecutor } from '../../../tools/executors/DefaultToolExecutor.js';
import { DefaultChatMessageTransformer } from '../../../../transformers/default/DefaultChatMessageTransformer.js';
import { OpenAIResponsesApiMessageMapper } from '../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';

const model = 'MiniMax-M4';

function configuration(enabled: boolean, apiKey = 'fixture') {
  const config = sinon.createStubInstance(ConfigService);
  config.getOptionalBoolean.withArgs('ai.llm.providers.minimax.enabled').returns(enabled);
  config.getOptionalString.withArgs('ai.llm.providers.minimax.apiKey').returns(apiKey);
  config.getString.withArgs('ai.llm.providers.minimax.apiUrl').returns('https://minimax.test/v1/');
  return config;
}

function provider(enabled: boolean, apiKey = 'fixture') {
  return new MiniMaxLLMProvider(configuration(enabled, apiKey), null!, null!, null!, null!);
}

describe('MiniMax Responses', () => {
  afterEach(() => sinon.restore());

  it('qualifies only live Responses model IDs and shares discovery across concurrent callers', async () => {
    const fetch = sinon.stub(globalThis, 'fetch').resolves(Response.json({
      data: [model, 'MiniMax-M2.7', 'speech-2.8-hd', 'MiniMax-M3', model].map(id => ({ id })),
    }));
    assert.deepEqual(await provider(false).getModels(), []);
    assert.deepEqual(await provider(true, '').getModels(), []);
    sinon.assert.notCalled(fetch);

    const llm = provider(true);
    const [models, valid] = await Promise.all([llm.getModels(), llm.isValidModel('minimax/' + model)]);
    assert.deepEqual(models.map(m => m.id), ['minimax/MiniMax-M4', 'minimax/MiniMax-M3']);
    assert.equal(models[0].providerModel, model);
    assert.deepEqual(models[0].inputModalities, ['text', 'image']);
    assert.equal(await llm.isValidModel(model), false);
    assert.equal(await llm.isValidModel('minimax/MiniMax-M3.1-Flash'), false);
    assert.equal(valid, true);
    assert.equal(hasToolCoordinator(llm), true);
    sinon.assert.calledOnce(fetch);
    assert.equal(fetch.firstCall.args[0], 'https://minimax.test/v1/models');
    assert.equal(new Headers(fetch.firstCall.args[1]?.headers).get('authorization'), 'Bearer fixture');
  });

  it('forwards native call IDs and only settings supported by MiniMax Responses', () => {
    const input: Responses.ResponseInput = [
      { type: 'function_call', id: 'request_fc_0', call_id: 'call_native', name: 'lookup', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call_native', output: 'reference' },
    ];
    const tool = { type: 'function' as const, name: 'lookup', parameters: { type: 'object' }, strict: true };
    const request = miniMaxRequest({
      model,
      input,
      tools: [tool],
      previous_response_id: 'previous',
      reasoning: { summary: 'detailed', effort: 'xhigh' },
      store: true,
      parallel_tool_calls: true,
    });
    assert.equal(request.input, input);
    assert.equal(request.model, model);
    assert.deepEqual(request.reasoning, { effort: 'xhigh' });
    assert.deepEqual(request.tools, [{ ...tool, description: undefined, strict: null }]);
    assert.equal(request.tool_choice, 'auto');
    assert.equal(request.previous_response_id, undefined);
    assert.equal(request.parallel_tool_calls, undefined);
    assert.equal(request.store, undefined);
    assert.throws(() => miniMaxRequest({ model, input, text: { format: { type: 'json_object' } } }));
    assert.throws(() => miniMaxRequest({ model, input, tools: [{ type: 'image_generation' }] }));
    assert.throws(() => provider(true).validateSettings('minimax/' + model, { reasoningEffort: 'none' }));
  });

  it('counts the image and issues the generation request on the same MiniMax endpoint and model', async () => {
    const config = configuration(true);
    config.getNumber.returns(3);
    const processor = sinon.createStubInstance(ToolProcessor);
    processor.toTools.returns([]);
    const responses = new OpenAIResponsesApiService(
      sinon.createStubInstance(WinstonLoggerService),
      new OpenAI({ apiKey: 'different-root-key' }),
      sinon.createStubInstance(DefaultToolExecutor),
      processor,
      config,
      { defaultSystemMessage: 'Read the image.', memoryMessagePrefix: '', conversationRecapInstructions: '' },
    );
    const llm = new MiniMaxLLMProvider(
      config, responses, null!, new OpenAIResponsesApiMessageMapper(), new DefaultChatMessageTransformer(),
    );
    const session = createRunExecutionSession('run');
    session.assertBinding = async binding => {
      assert.equal(binding.model, 'minimax/' + model);
      const identity = responses.getContinuationIdentity(model, { apiKey: 'fixture', baseURL: 'https://minimax.test/v1' });
      assert.equal(binding.transportIdentity, identity);
    };
    session.prepareRequest = async (_binding, items, adapter) => {
      assert.equal(await adapter?.countTokens(items), 275);
      return [...items];
    };
    const image = 'data:image/png;base64,abc';
    const fetch = sinon.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(Response.json({ data: [{ id: model }] }));
    fetch.onSecondCall().resolves(Response.json({ object: 'response.input_tokens', input_tokens: 275 }));
    fetch.onThirdCall().resolves(Response.json({
      id: 'resp1',
      model,
      status: 'completed',
      output: [{
        type: 'message',
        id: 'msg1',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: '4826', annotations: [] }],
      }],
    }));
    const response = await llm.getResponse({
      model: 'minimax/' + model,
      userId: 'user',
      messages: [{ role: 'user', content: [{ type: 'image', url: image }] }],
      toolExecutionContext: { userId: 'user', executionSession: session },
    });
    assert('content' in response && response.content.some(item => item.type === 'text' && item.text === '4826'));
    assert.deepEqual(fetch.getCalls().map(call => String(call.args[0])), [
      'https://minimax.test/v1/models',
      'https://minimax.test/v1/responses/input_tokens',
      'https://minimax.test/v1/responses',
    ]);
    for (const call of fetch.getCalls().slice(1)) {
      const body = JSON.parse(String(call.args[1]?.body));
      assert.equal(body.model, model);
      assert.deepEqual(body.input[0].content[1], { type: 'input_image', detail: 'high', image_url: image });
      assert.equal(new Headers(call.args[1]?.headers).get('authorization'), 'Bearer fixture');
    }
  });

  it('displays provider reasoning while preserving the native replay item', () => {
    const item: Responses.ResponseReasoningItem = {
      type: 'reasoning',
      id: 'r1',
      summary: [],
      content: [{ type: 'reasoning_text', text: 'Considering the clues' }],
    };
    assert.deepEqual(miniMaxDisplayOutput([item])[0], {
      ...item,
      summary: [{ type: 'summary_text', text: 'Considering the clues' }],
    });
    assert.deepEqual(item.summary, []);
  });

  it('requires a terminal event from the selected upstream model', async () => {
    async function* source(upstream?: string) {
      if (upstream) {
        yield {
          type: 'response.completed',
          sequence_number: 0,
          response: {
            model: upstream,
            status: 'completed',
            output: [{
              type: 'message',
              id: 'msg1',
              status: 'completed',
              role: 'assistant',
              content: [{ type: 'output_text', text: 'done', annotations: [] }],
            }],
          },
        } as unknown as Responses.ResponseCompletedEvent;
      }
    }
    const completed = miniMaxStream(source(model), model);
    assert.equal((await completed.next()).value?.type, 'response.completed');
    assert.equal((await completed.next()).done, true);
    await assert.rejects(miniMaxStream(source('other'), model).next(), { code: 'provider_model_unavailable' });
    await assert.rejects(miniMaxStream(source(), model).next(), { code: 'llm_response_incomplete' });
  });

  it('rejects a terminal tool call which differs from the streamed arguments', async () => {
    const call: Responses.ResponseFunctionToolCall = {
      type: 'function_call',
      id: 'fc1',
      call_id: 'call1',
      name: 'lookup',
      arguments: '{"id":1}',
    };
    async function* source() {
      yield { type: 'response.output_item.done', item: call } as Responses.ResponseOutputItemDoneEvent;
      yield {
        type: 'response.completed',
        response: { model, status: 'completed', output: [{ ...call, arguments: '{"id":2}' }] },
      } as Responses.ResponseCompletedEvent;
    }

    const stream = miniMaxStream(source(), model);
    assert.equal((await stream.next()).value?.type, 'response.output_item.done');
    await assert.rejects(stream.next(), { code: 'llm_response_incomplete' });
  });

  it('requires an answer or a function call before accepting a completed response', () => {
    const response = { model, status: 'completed' as const, output: [] };
    assert.throws(() => validateMiniMaxResponse(response, model), { code: 'llm_response_incomplete' });
  });
});
