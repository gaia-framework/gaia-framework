import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import OpenAI from 'openai';
import type { Responses } from 'openai/resources/responses/responses.js';
import { MiniMaxLLMProvider } from './MiniMaxLLMProvider.js';
import { displayReasoningText } from '../compatible/ResponsesDisplay.js';
import { miniMaxRequest, miniMaxStream, validateMiniMaxResponse } from './MiniMaxResponses.js';
import { hasToolCoordinator } from '../../../../../domain/services/runs/RunToolApprovalProviderCapability.js';
import { createRunExecutionSession } from '../../../../../domain/services/runs/RunExecutionSession.test.fixture.js';
import { OpenAIResponsesApiService } from '../openai/responses/OpenAIResponsesApiService.js';
import { WinstonLoggerService } from '../../../../services/logging/WinstonLoggerService.js';
import { ToolProcessor } from '../../../tools/processing/ToolProcessor.js';
import { DefaultToolExecutor } from '../../../tools/executors/DefaultToolExecutor.js';
import { DefaultChatMessageTransformer } from '../../../../transformers/default/DefaultChatMessageTransformer.js';
import { OpenAIResponsesApiMessageMapper } from '../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';
import { ResponsesApiStreamService } from '../../../../services/chat/ResponsesApiStreamService.js';
import type { LLMResponseOptions } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import type { LLMExecutionEvent } from '../../../../../domain/models/messages/MessageEvent.js';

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

function connectedProvider() {
  const config = configuration(true);
  config.getNumber.returns(3);

  const logger = sinon.createStubInstance(WinstonLoggerService);
  const executor = sinon.createStubInstance(DefaultToolExecutor);
  const processor = sinon.createStubInstance(ToolProcessor);
  processor.toTools.returns([]);

  const responses = new OpenAIResponsesApiService(
    logger, new OpenAI({ apiKey: 'different-root-key' }), executor, processor, config,
    { defaultSystemMessage: 'Read the image.', memoryMessagePrefix: '', conversationRecapInstructions: '' },
  );
  const streams = new ResponsesApiStreamService(config, logger, executor, null!, null!);
  const llm = new MiniMaxLLMProvider(
    config, responses, streams, new OpenAIResponsesApiMessageMapper(), new DefaultChatMessageTransformer(),
  );

  return { responses, llm };
}

function chatEvents(wire: Array<{ type: string } & Record<string, unknown>>, options: Partial<LLMResponseOptions> = {}) {
  const fetch = sinon.stub(globalThis, 'fetch');
  fetch.onFirstCall().resolves(Response.json({ data: [{ id: model }] }));
  const frames = wire.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('');
  fetch.onSecondCall().resolves(new Response(frames, { headers: { 'Content-Type': 'text/event-stream' } }));

  return connectedProvider().llm.getResponseStream({
    model: 'minimax/' + model,
    userId: 'user',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Answer briefly.' }] }],
    ...options,
  });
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
    assert.deepEqual(models.map(m => m.maxOutputTokens), [256_000, 512_000]);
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
    const { llm, responses } = connectedProvider();
    const session = createRunExecutionSession('run');
    session.assertBinding = async binding => {
      assert.equal(binding.model, 'minimax/' + model);
      const identity = responses.getContinuationIdentity(model, { apiKey: 'fixture', baseURL: 'https://minimax.test/v1' });
      assert.equal(binding.transportIdentity, identity);
    };
    session.prepareRequest = async (_binding, items, adapter) => {
      assert.equal(adapter?.reservedOutputTokens, 256_000);
      assert.equal(await adapter?.countTokens(items), 275);
      assert.equal(adapter?.countAccuracy, 'measured');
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
    assert.equal(JSON.parse(String(fetch.thirdCall.args[1]?.body)).max_output_tokens, 256_000);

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
    assert.deepEqual(displayReasoningText([item])[0], {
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

  describe('GAIA streamed answer events', () => {
    const message = {
      type: 'message',
      id: 'msg1',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: 'hello world' }],
    };
    const terminal = { type: 'response.completed', response: { model, status: 'completed', output: [message] } };
    const delta = (text: string) => ({ type: 'response.output_text.delta', item_id: message.id, delta: text });
    const itemDone = { type: 'response.output_item.done', item: message };

    for (const test of [
      { name: 'complete deltas', input: [delta('hello '), delta('world'), itemDone], expected: ['hello ', 'world'] },
      { name: 'terminal only', input: [], expected: ['hello world'] },
      { name: 'item completion without deltas', input: [itemDone], expected: ['hello world'] },
      { name: 'truncated deltas', input: [delta('hello '), itemDone], expected: ['hello ', 'world'] },
    ]) {
      it('completes exactly one full answer with ' + test.name, async () => {
        const events: LLMExecutionEvent[] = [];
        for await (const event of chatEvents([...test.input, terminal])) events.push(event);

        const deltas = events.flatMap(event => event.type === 'message.delta' && 'delta' in event ? [event] : []);
        assert.deepEqual(deltas.map(event => event.delta), test.expected);
        const completed = events.flatMap(event => event.type === 'message.completed' && 'message' in event ? [event] : []);
        assert.equal(completed.length, 1);
        assert.deepEqual(completed[0].message?.content, [
          { type: 'text', text: 'hello world', contentItemId: deltas[0].contentItemId },
        ]);
      });
    }

    it('rejects a contradictory streamed prefix without completing the message', async () => {
      const events: LLMExecutionEvent[] = [];
      await assert.rejects(async () => {
        for await (const event of chatEvents([delta('different answer'), terminal])) events.push(event);
      }, { code: 'llm_response_incomplete' });
      assert(!events.some(event => event.type === 'message.completed'));
    });

    it('requires a final answer when the terminal output contains only commentary', async () => {
      const response = { ...terminal.response, output: [{ ...message, phase: 'commentary' }] };
      const events: LLMExecutionEvent[] = [];
      await assert.rejects(async () => {
        for await (const event of chatEvents([{ type: terminal.type, response }])) events.push(event);
      }, { code: 'llm_response_incomplete' });
      assert(!events.some(event => event.type === 'message.completed'));
    });

    it('rejects an interrupted stream without completing the message or recording usage', async () => {
      const onModelUsage = sinon.stub().resolves();
      const events: LLMExecutionEvent[] = [];
      const stream = chatEvents([delta('hello ')], { toolExecutionContext: { userId: 'user', onModelUsage } });

      await assert.rejects(async () => {
        for await (const event of stream) events.push(event);
      }, { code: 'llm_response_incomplete' });
      assert(!events.some(event => event.type === 'message.completed'));
      sinon.assert.notCalled(onModelUsage);
    });

    for (const status of ['incomplete', 'failed']) {
      it('records provider usage before rejecting response.' + status, async () => {
        const onModelUsage = sinon.stub().resolves();
        const response = {
          model,
          status,
          ...(status === 'incomplete'
            ? { incomplete_details: { reason: 'max_output_tokens' } }
            : { error: { code: 'provider_failure' } }),
          usage: { input_tokens: 11, output_tokens: 24, output_tokens_details: { reasoning_tokens: 19 } },
        };
        const stream = chatEvents([{ type: 'response.' + status, response }], {
          toolExecutionContext: { userId: 'user', onModelUsage },
        });

        await assert.rejects(async () => { for await (const _ of stream) { /* consume the terminal event */ } },
          { code: status === 'incomplete' ? 'llm_output_limit_reached' : 'llm_response_incomplete' });
        sinon.assert.calledOnceWithExactly(onModelUsage, {
          inputTokens: 11, outputTokens: 24, reasoningOutputTokens: 19, cachedInputTokens: undefined,
        });
      });
    }
  });
});
