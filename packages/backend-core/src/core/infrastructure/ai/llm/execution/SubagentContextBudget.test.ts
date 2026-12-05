import { rejects } from 'node:assert/strict';
import { expect } from 'chai';
import sinon from 'sinon';
import OpenAI from 'openai';
import { ConfigService } from '@gaia-framework/config';
import { ToolProcessor } from '../../tools/processing/ToolProcessor.js';
import { DefaultToolExecutor } from '../../tools/executors/DefaultToolExecutor.js';
import { WinstonLoggerService } from '../../../services/logging/WinstonLoggerService.js';
import type { ToolExecutionContext } from '../../../../domain/models/tools/ToolExecutionContext.js';
import { GroqService } from '../providers/groq/GroqService.js';
import { OpenAIChatCompletionsService } from '../providers/openai/chat-completions/OpenAIChatCompletionsService.js';
import { OpenAIResponsesApiService } from '../providers/openai/responses/OpenAIResponsesApiService.js';
import { AnthropicService } from '../providers/anthropic/AnthropicService.js';
import { anthropicModelInfo } from '../providers/anthropic/AnthropicConfig.js';
import { GoogleAIService } from '../providers/google/GoogleAIService.js';
import { reserveContextSummary } from './ModelRequestPolicy.js';
import type { ResponseInputItem } from 'openai/resources/responses/responses.js';
import { responsesContextCodec } from '../context/codecs/PortableContextCodecs.js';

const summary = JSON.stringify({ objective: 'Finish', constraints: [], decisions: [], completedWork: [], remainingWork: [], resources: [] });

describe('delegated context request budget', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  it('fails closed without a summary admission capability or a valid output ceiling', async () => {
    const context: ToolExecutionContext = { userId: 'owner', subagentBudget: true };

    await rejects(reserveContextSummary(1024, context), { code: 'provider_request_rejected' });
    const reserve = sandbox.stub().resolves();

    for (const cap of [0, -1, 1.5, NaN, Infinity]) {
      await rejects(reserveContextSummary(cap, { ...context, reserveAdditionalModelRequest: reserve }), { code: 'provider_request_rejected' });
    }

    sinon.assert.notCalled(reserve);
  });

  for (const groq of [false, true]) {
    for (const rejected of [false, true]) {
      for (const usageKnown of [false, true]) {
        it(`${groq ? 'Groq' : 'OpenAI Chat'} independently accounts a summary (${rejected ? 'denied' : 'admitted'}, usage ${usageKnown ? 'known' : 'unknown'})`, async () => {
          const settle = sandbox.stub().resolves();
          const mainUsage = sandbox.stub().resolves();
          const reserve = sandbox.stub().resolves(settle);
          const denied = new Error('Shared budget exhausted');

          if (rejected) reserve.rejects(denied);

          const config = sandbox.createStubInstance(ConfigService);

          config.getString.returns('test-key');
          const tools = sandbox.createStubInstance(ToolProcessor);

          tools.toTools.returns([]);
          const service = groq ? new GroqService(tools, config)
            : new OpenAIChatCompletionsService(sandbox.createStubInstance(WinstonLoggerService), tools, new OpenAI({ apiKey: 'test-key' }), config);
          const request = sandbox.stub(service, 'getChatCompletion').resolves({
            object: 'chat.completion',
            choices: [{
              index: 0,
              logprobs: null,
              finish_reason: 'stop',
              message: { role: 'assistant', content: summary }
            }],
            ...(usageKnown ? { usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } } : {}),
          });
          const context: ToolExecutionContext = {
            userId: 'owner',
            subagentBudget: true,
            reserveAdditionalModelRequest: reserve,
            onModelUsage: mainUsage
          };
          const adapter = service instanceof GroqService
            ? service.createContextAdapter('groq/openai/gpt-oss-120b', [], context, { maxTokens: 2048 })
            : service.createContextAdapter('openai/gpt-4o-audio-preview', [], { maxTokens: 2048 }, context);
          const input = Array.from({ length: 8 }, () => ({ role: 'user' as const, content: 'History' }));

          if (rejected) {
            await rejects(adapter.compact(input, 100_000), error => error === denied);
            sinon.assert.notCalled(request);
            sinon.assert.notCalled(settle);
          } else {
            const compacted = await adapter.compact(input, 100_000);

            expect(compacted.slice(-4)).to.deep.equal(input.slice(-4));
            sinon.assert.callOrder(reserve, request, settle);
            sinon.assert.calledOnceWithExactly(settle, {
              inputTokens: usageKnown ? 7 : undefined,
              outputTokens: usageKnown ? 3 : undefined,
              cachedInputTokens: undefined,
              reasoningOutputTokens: undefined
            });
            expect(request.firstCall.args[3]?.maxTokens).to.equal(2048);
            expect(request.firstCall.args[5]).to.equal(context);
            expect(request.firstCall.args[2]).to.deep.equal([]);
          }

          sinon.assert.calledOnceWithExactly(reserve, 2048);
          sinon.assert.notCalled(mainUsage);
        });
      }
    }
  }

  for (const azure of [false, true]) {
    for (const rejected of [false, true]) {
      for (const usageKnown of [false, true]) {
        it(`${azure ? 'Azure' : 'OpenAI'} Responses independently accounts a tool-free summary (${rejected ? 'denied' : 'admitted'}, usage ${usageKnown ? 'known' : 'unknown'})`, async () => {
          const settle = sandbox.stub().resolves();
          const mainUsage = sandbox.stub().resolves();
          const reserve = sandbox.stub().resolves(settle);
          const denied = new Error('Shared budget exhausted');

          if (rejected) reserve.rejects(denied);

          const fetch = sandbox.stub(globalThis, 'fetch').resolves(new Response(JSON.stringify({
            id: 'summary',
            status: 'completed',
            output: [{ type: 'message', content: [{ type: 'output_text', text: summary }] }],
            ...(usageKnown ? { usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 } } : {}),
          }), { headers: { 'content-type': 'application/json' } }));
          const tools = sandbox.createStubInstance(ToolProcessor);

          tools.toTools.returns([]);
          const service = new OpenAIResponsesApiService(sandbox.createStubInstance(WinstonLoggerService), new OpenAI({ apiKey: 'test-key' }),
            sandbox.createStubInstance(DefaultToolExecutor), tools, sandbox.createStubInstance(ConfigService),
            { defaultSystemMessage: 'System', memoryMessagePrefix: '', conversationRecapInstructions: '' });
          const context: ToolExecutionContext = {
            userId: 'owner',
            subagentCoordination: true,
            reserveAdditionalModelRequest: reserve,
            onModelUsage: mainUsage
          };
          const model = {
            id: azure ? 'azure/team-sol' : 'openai/team-sol',
            providerModel: 'deployment-sol',
            displayName: 'Team Sol',
            provider: azure ? 'Azure' : 'OpenAI',
            type: 'llm' as const,
            maxContextLength: 64000,
            maxOutputTokens: 16000
          };
          const adapter = service.createContextAdapter({
            messages: [],
            model: model.id,
            userId: 'owner',
            settings: { maxTokens: 2048 },
            toolExecutionContext: context
          }, {
            ...(azure ? { apiKey: 'azure-test-key', baseURL: 'https://example.services.ai.azure.com/openai/v1/' } : {}),
            inputTokenCounter: () => 50,
          }, [model]);
          const input: ResponseInputItem[] = [
            { role: 'developer', content: 'Trusted system constraints' },
            ...Array.from({ length: 8 }, () => ({ role: 'user' as const, content: 'History' })),
          ];

          if (rejected) {
            await rejects(adapter.compact(input, 32_000), error => error === denied);
            sinon.assert.notCalled(fetch);
            sinon.assert.notCalled(settle);
          } else {
            const compacted = await adapter.compact(input, 32_000);

            expect(compacted[0]).to.deep.equal(input[0]);
            expect(compacted.slice(-4)).to.deep.equal(input.slice(-4));
            expect(adapter.continuationIdentity).to.be.a('string');
            sinon.assert.callOrder(reserve, fetch, settle);
            sinon.assert.calledOnceWithExactly(settle, {
              inputTokens: usageKnown ? 7 : undefined,
              outputTokens: usageKnown ? 3 : undefined,
              cachedInputTokens: undefined,
              reasoningOutputTokens: undefined
            });
            sinon.assert.calledOnce(fetch);
            expect(String(fetch.firstCall.args[0])).to.equal(azure
              ? 'https://example.services.ai.azure.com/openai/v1/responses' : 'https://api.openai.com/v1/responses');
            const body = JSON.parse(String(fetch.firstCall.args[1]?.body));

            expect(body).to.include({ model: 'deployment-sol', max_output_tokens: 2048 });
            expect(body.tools ?? []).to.deep.equal([]);
            expect(body.tool_choice).to.equal('none');
            expect(body.instructions).to.include('Summarize the supplied conversation');
          }

          sinon.assert.calledOnceWithExactly(reserve, 2048);
          sinon.assert.notCalled(mainUsage);
        });
      }
    }
  }

  it('preserves Responses client tool pairs across a retained history boundary', () => {
    const tools: ResponseInputItem[] = [
      { type: 'function_call', call_id: 'function', name: 'read', arguments: '{}' },
      { type: 'custom_tool_call', call_id: 'custom', name: 'custom', input: 'request' },
      { type: 'function_call_output', call_id: 'function', output: 'result' },
      { type: 'custom_tool_call_output', call_id: 'custom', output: 'result' },
    ];
    const input: ResponseInputItem[] = [{ role: 'user', content: 'History' }, ...tools, { role: 'user', content: 'Continue' }];
    const partition = responsesContextCodec.partition(input);

    expect(partition.recent.slice(0, 4)).to.deep.equal(tools);
    expect(() => responsesContextCodec.partition(tools.slice(0, 2))).to.throw('invalid_compaction');
    expect(() => responsesContextCodec.partition(tools.slice(2))).to.throw('invalid_compaction');
  });

  it('disables Anthropic transport retries for bounded summary requests', async () => {
    const config = sandbox.createStubInstance(ConfigService);

    config.getString.returns('test-key');
    const service = new AnthropicService(sandbox.createStubInstance(WinstonLoggerService), sandbox.createStubInstance(ToolProcessor), config);
    const final = sandbox.stub().resolves({});
    const stream = sandbox.stub().returns({ finalMessage: final, abort: sandbox.stub() });

    Object.assign(service, { anthropic: { messages: { stream } } });
    const signal = new AbortController().signal;

    await service.summarizeContext([], anthropicModelInfo[0], 'Summary', 1024, signal, { userId: 'owner', subagentBudget: true });
    expect(stream.firstCall.args[1]).to.deep.equal({ signal, maxRetries: 0 });
  });

  for (const streaming of [false, true]) {
    it(`makes one physical Google request on delegated ${streaming ? 'streaming' : 'buffered'} 503 failure`, async () => {
      const config = sandbox.createStubInstance(ConfigService);

      config.getOptionalString.withArgs('ai.llm.providers.google.apiKey').returns('test-key');
      const tools = sandbox.createStubInstance(ToolProcessor);

      tools.getSchemasForTools.returns([]);
      const service = new GoogleAIService(sandbox.createStubInstance(WinstonLoggerService), tools, config);
      const fetch = sandbox.stub(globalThis, 'fetch').callsFake(async () => new Response(JSON.stringify({
        error: { code: 503, status: 'UNAVAILABLE', message: 'Synthetic unavailable response' },
      }), { status: 503, headers: { 'content-type': 'application/json' } }));
      const options = {
        tools: [],
        settings: { maxTokens: 1000 },
        toolExecutionContext: { userId: 'owner', subagentBudget: true as const }
      };
      const contents = [{ role: 'user', parts: [{ text: 'Synthetic request' }] }];

      await rejects(streaming ? service.getModelResponseStream(contents, 'google/gemini-3.5-flash', options)
        : service.getModelResponse(contents, 'google/gemini-3.5-flash', options));
      sinon.assert.calledOnce(fetch);
    });
  }
});
