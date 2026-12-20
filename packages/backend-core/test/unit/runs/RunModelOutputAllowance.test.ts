import { personalContextScopes } from '../../../src/core/application/services/projects/PersonalContextScopes.test.fixture.js';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { LLMExecutionServiceImpl } from '../../../src/core/domain/services/chat/LLMExecutionServiceImpl.js';
import type { LLMSettings } from '../../../src/core/domain/models/llms/LLMSettings.js';
import type { RunContinuationState } from '../../../src/core/domain/models/runs/RunContinuationState.js';
import { captureRunExecutionSettings } from '../../../src/core/application/services/runs/CaptureRunExecutionSettings.js';
import { RunExecutionSessionFactoryImpl } from '../../../src/core/application/services/runs/RunExecutionSessionFactoryImpl.js';
import { AesGcmRunApprovalContinuationProtector } from '../../../src/core/infrastructure/services/runs/approval/AesGcmRunApprovalContinuationProtector.js';
import { OllamaService } from '../../../src/core/infrastructure/ai/llm/providers/ollama/OllamaService.js';
import { OllamaCloudService } from '../../../src/core/infrastructure/ai/llm/providers/ollama/OllamaCloudService.js';
import { OllamaCloudLLMProvider, OllamaLLMProvider } from '../../../src/core/infrastructure/ai/llm/providers/ollama/OllamaLLMProvider.js';
import { LMStudioService } from '../../../src/core/infrastructure/ai/llm/providers/lmstudio/LMStudioService.js';
import { LMStudioLLMProvider } from '../../../src/core/infrastructure/ai/llm/providers/lmstudio/LMStudioLLMProvider.js';
import { LocalLLMChatProviderService } from '../../../src/core/infrastructure/ai/llm/providers/local/LocalLLMChatProviderService.js';
import { ChatCompletionService } from '../../../src/core/infrastructure/services/chat/ChatCompletionService.js';
import { ChatCompletionStreamService } from '../../../src/core/infrastructure/services/chat/ChatCompletionStreamService.js';
import { OpenAIChatMessageMapper } from '../../../src/core/infrastructure/mappers/chat/openai/OpenAIChatMessageMapper.js';
import { DefaultChatMessageTransformer } from '../../../src/core/infrastructure/transformers/default/DefaultChatMessageTransformer.js';
import { WinstonLoggerService } from '../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { LLMProviderRegistryImpl } from '../../../src/core/infrastructure/ai/llm/LLMProviderRegistryImpl.js';
import { SubagentRunCoordinatorImpl } from '../../../src/core/application/services/subagents/SubagentRunCoordinatorImpl.js';
import { ToolProcessor } from '../../../src/core/infrastructure/ai/tools/processing/ToolProcessor.js';

describe('Run model output allowance', () => {
  afterEach(() => sinon.restore());

  const settingsCases: Array<LLMSettings | undefined> = [undefined, Object.freeze({ temperature: 0.3 }), Object.freeze({ maxTokens: 1024, temperature: 0.2 })];

  for (const providerId of ['ollama', 'lmstudio', 'ollama-cloud'] as const) {
    for (const streaming of [false, true]) {
      it(`does not retry accounted ${providerId} generation when streaming=${streaming}`, async () => {
        const f = await providerFixture(providerId, { nativeTransport: true });
        const events: string[] = [];
        const consume = async () => {
          for await (const _event of f.service.executeEvents({
            model: `${providerId}/small-model`,
            userId: 'user',
            runId: 'run',
            tools: [],
            messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }],
            providerStreamingEnabled: streaming,
            execution: f.execution,
            executionSession: f.session
          })) {
            assert(typeof _event.type === 'string');
            events.push(_event.type);
          }
        };

        if (streaming) {
          await consume();
          assert(events.includes('error'));
        } else await assert.rejects(consume(), providerId === 'ollama-cloud'
          ? { category: 'provider_unavailable' } : /local model request failed/);

        assert.equal(f.physicalRequests.length, 1);
        sinon.assert.calledOnce(f.coordinator.reserveModelRequest);
        sinon.assert.notCalled(f.coordinator.settleModelRequest);
      });
    }

    it(`charges one ${providerId} summary and keeps failed usage conservative without retry`, async () => {
      const f = await providerFixture(providerId, { nativeTransport: true, contextLength: 16384 });
      const messages = Array.from({ length: 6 }, (_, index) => ({
        role: index % 2 ? 'assistant' as const : 'user' as const,
        content: [{ type: 'text' as const, text: index < 2 ? ' token'.repeat(5500) : 'Recent exchange' }]
      }));

      await assert.rejects(async () => {
        for await (const _event of f.service.executeEvents({
          model: `${providerId}/small-model`,
          userId: 'user',
          runId: 'run',
          tools: [],
          messages,
          settings: { maxTokens: 2048 },
          providerStreamingEnabled: false,
          execution: f.execution,
          executionSession: f.session
        })) { /* Summary fails before the ordinary dispatch. */ }
      }, error => error instanceof Error && 'reason' in error && error.reason === 'compaction_failed');
      assert.equal(f.physicalRequests.length, 1);
      sinon.assert.calledTwice(f.coordinator.reserveModelRequest);
      assert.equal(f.coordinator.reserveModelRequest.firstCall.args[2], 2048);
      const summaryCap = f.coordinator.reserveModelRequest.secondCall.args[2]!;

      assert(summaryCap >= 128 && summaryCap <= 2048);
      const body = f.physicalRequests[0];

      assert.equal(body.options?.num_predict ?? body.max_output_tokens ?? body.max_tokens, summaryCap);
      sinon.assert.notCalled(f.coordinator.settleModelRequest);
    });

    it(`retains configured ${providerId} retries for unaccounted requests`, async () => {
      const f = await providerFixture(providerId, { nativeTransport: true, succeedOnRetry: true });

      for await (const _event of f.service.executeEvents({
        model: `${providerId}/small-model`,
        userId: 'user',
        tools: [],
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }],
        settings: { maxTokens: 1024 },
        providerStreamingEnabled: false
      })) { /* Legacy requests still retry. */ }

      assert.equal(f.physicalRequests.length, 2);
      sinon.assert.notCalled(f.coordinator.reserveModelRequest);
    });

    for (const settings of settingsCases) {
      it(`uses ${providerId} model defaults before admission with ${JSON.stringify(settings)}`, async () => {
        const f = await providerFixture(providerId);
        const original = settings && { ...settings };
        const expected = settings?.maxTokens ?? (providerId === 'ollama-cloud' ? 1024 : 2048);
        const events = [];

        for await (const event of f.service.executeEvents({
          model: `${providerId}/small-model`,
          userId: 'user',
          runId: 'run',
          tools: [],
          messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }],
          providerStreamingEnabled: false,
          settings,
          execution: f.execution,
          executionSession: f.session,
        }))
          events.push(event);

        assert.equal(events.at(-1)?.type, 'message.completed');
        sinon.assert.calledOnceWithExactly(f.coordinator.reserveModelRequest, 'run', 'user', expected, sinon.match.string);
        assert.equal(f.complete.firstCall.args[2].settings?.maxTokens, expected);
        assert.equal(f.complete.firstCall.args[2].settings?.temperature, settings?.temperature);
        sinon.assert.callOrder(f.coordinator.reserveModelRequest, f.complete);
        assert.deepEqual(settings, original);
        assert.notEqual(f.complete.firstCall.args[2].settings, settings);
        assert(f.state()?.workingContext, 'The real context/session preparation must complete');
      });
    }
  }
});

async function providerFixture(providerId: 'ollama' | 'lmstudio' | 'ollama-cloud', options: {
  nativeTransport?: boolean; contextLength?: number; succeedOnRetry?: boolean;
} = {}) {
  const logger = sinon.createStubInstance(WinstonLoggerService);
  const tools = sinon.createStubInstance(ToolProcessor);

  tools.toTools.returns([]);
  tools.getSchemasForTools.returns([]);
  const contextLength = options.contextLength ?? 4096;
  const physicalRequests: Array<{ options?: { num_predict: number }; max_output_tokens?: number; max_tokens?: number }> = [];
  const config = {
    getString: () => 'http://local-model.invalid',
    getNumber: (key: string) => key.endsWith('defaultContextLength') ? contextLength : key.endsWith('maximumRetries') ? 1 : 1000,
    getBoolean: () => true,
    getOptionalNumber: () => undefined,
    getOptionalString: (key: string) => {
      if (key === 'ai.llm.providers.ollama-cloud.apiKey') return 'test-cloud-key';
      if (key === 'toolApprovals.providerContinuationEncryptionKey') return 'ab'.repeat(32);
    },
    getOptional: (key: string) => key === 'ai.llm.options.execution' ? { context: { mode: 'auto' } } : undefined,
  };
  // Both discovery and model responses are fixtures, including requests issued by the cloud SDK.
  sinon.stub(globalThis, 'fetch').callsFake(async (input, init) => {
    const pathname = new URL(String(input)).pathname;

    if (pathname === '/api/chat' || pathname === '/v1/responses' || pathname === '/v1/chat/completions') {
      physicalRequests.push(JSON.parse(String(init?.body)));

      if (!options.succeedOnRetry || physicalRequests.length === 1) return new Response(null, { status: 503 });

      if (providerId === 'ollama-cloud') return json({
        id: 'result', object: 'chat.completion', created: 0, model: 'small-model',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Done' } }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      });

      return providerId === 'ollama'
        ? json({
          model: 'small-model',
          message: { role: 'assistant', content: 'Done' },
          done: true,
          done_reason: 'stop'
        })
        : json({
          id: 'result',
          model: 'small-model',
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'Done' }] }]
        });
    }

    if (pathname === '/api/tags') return json({ models: [{ name: 'small-model', capabilities: ['completion'] }] });

    if (pathname === '/api/ps') return json({ models: [{ name: 'small-model', context_length: contextLength }] });

    if (pathname === '/api/show') return json({
      capabilities: ['completion'],
      model_info: { 'llama.context_length': providerId === 'ollama-cloud' ? contextLength : contextLength * 2 },
    });

    if (pathname === '/api/v1/models') return json({
      models: [{
        type: 'llm',
        key: 'small-model',
        max_context_length: contextLength * 2,
        loaded_instances: [{ config: { context_length: contextLength } }]
      }]
    });

    throw new Error(`Unexpected external request: ${pathname}`);
  });
  const adapter = providerId === 'ollama-cloud' ? new OllamaCloudService(logger, config as never, tools)
    : providerId === 'ollama'
    ? new OllamaService(logger, config as never, tools, {} as never)
    : new LMStudioService(logger, config as never, tools);
  const complete = sinon.stub(adapter, 'complete').resolves({
    id: 'response',
    object: 'chat.completion',
    created: 0,
    model: 'small-model',
    choices: [{
      index: 0,
      finish_reason: 'stop',
      logprobs: null,
      message: { role: 'assistant', content: 'Done', refusal: null }
    }],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  });

  if (options.nativeTransport) complete.callThrough();

  const local = new LocalLLMChatProviderService(new ChatCompletionService(logger, {} as never, tools),
    new ChatCompletionStreamService({} as never, logger, tools), {} as never,
    new DefaultChatMessageTransformer(), new OpenAIChatMessageMapper(), config as never);
  const provider = adapter instanceof OllamaCloudService ? new OllamaCloudLLMProvider(adapter, local, config as never)
    : adapter instanceof OllamaService
    ? new OllamaLLMProvider(adapter, local, config as never)
    : new LMStudioLLMProvider(adapter, local, config as never);
  const [model] = await provider.getModels();

  assert.equal(model.maxContextLength, contextLength);
  if (providerId === 'ollama-cloud') {
    assert.equal(model.defaultSettings?.maxTokens, undefined);
  } else {
    assert.equal(model.defaultSettings?.maxTokens, providerId === 'lmstudio' ? Math.min(4096, contextLength / 2) : 2048);
  }
  const execution = captureRunExecutionSettings(undefined, config as never);
  let state: RunContinuationState | null = null;
  const factory = new RunExecutionSessionFactoryImpl({
    get: async () => state,
    save: async value => {
      state = { ...value, revision: value.revision + 1 };

      return state;
    },
  }, { getActiveCheckpointForRun: async () => null } as never,
    new AesGcmRunApprovalContinuationProtector(config as never), {
      storeStructuredMedia: async (value: unknown) => value,
      resolveStructuredMedia: async (value: unknown) => value,
    } as never);
  const session = await factory.create({
    authority: { runId: 'run', ownerId: 'owner' },
    userId: 'user',
    settings: execution,
    signal: new AbortController().signal
  });
  const registry = sinon.createStubInstance(LLMProviderRegistryImpl);

  registry.getLlmProviderForModel.resolves(provider);
  const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);

  coordinator.reserveModelRequest.resolves('reservation');
  coordinator.settleModelRequest.resolves();

  return {
    service: new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      coordinator,
      undefined,
      undefined,
      personalContextScopes),
    execution,
    session,
    coordinator,
    complete,
    physicalRequests,
    state: () => state
  };
}

function json(value: unknown) {
  return new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
}
