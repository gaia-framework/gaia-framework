import { CohereLLMProvider } from '../../../src/core/infrastructure/ai/llm/providers/cohere/CohereLLMProvider.js';
import { CloudflareLLMProvider } from '../../../src/core/infrastructure/ai/llm/providers/cloudflare/CloudflareLLMProvider.js';
import { CerebrasLLMProvider } from '../../../src/core/infrastructure/ai/llm/providers/cerebras/CerebrasLLMProvider.js';
import { MistralLLMProvider } from '../../../src/core/infrastructure/ai/llm/providers/mistral/MistralLLMProvider.js';
import { XAILLMProvider } from '../../../src/core/infrastructure/ai/llm/providers/xai/XAILLMProvider.js';
import { NvidiaLLMProvider } from '../../../src/core/infrastructure/ai/llm/providers/nvidia/NvidiaLLMProvider.js';
import { OpenRouterLLMProvider } from '../../../src/core/infrastructure/ai/llm/providers/openrouter/OpenRouterLLMProvider.js';
import { FoundryLocalLLMProvider } from '../../../src/core/infrastructure/ai/llm/providers/foundry-local/FoundryLocalLLMProvider.js';
import { ChatCompletionService } from '../../../src/core/infrastructure/services/chat/ChatCompletionService.js';
import { DefaultChatMessageTransformer } from '../../../src/core/infrastructure/transformers/default/DefaultChatMessageTransformer.js';
import { BasicChatMessageMapper } from '../../../src/core/infrastructure/mappers/chat/default/BasicChatMessageMapper.js';
import { ChatCompletionMessageMapper } from '../../../src/core/infrastructure/mappers/chat/default/ChatCompletionMessageMapper.js';
import { ChatCompletionRoles } from '../../../src/core/infrastructure/models/chat/messages/ChatCompletionMessage.js';
import { DeepSeekService } from '../../../src/core/infrastructure/ai/llm/providers/deepseek/DeepSeekService.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { ToolProcessor } from '../../../src/core/infrastructure/ai/tools/processing/ToolProcessor.js';
import { WinstonLoggerService } from '../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { CerebrasService } from '../../../src/core/infrastructure/ai/llm/providers/cerebras/CerebrasService.js';
import { builtInLLMProviderIds } from '../../../src/core/infrastructure/di/builtInLLMProviders.js';
import { MistralService } from '../../../src/core/infrastructure/ai/llm/providers/mistral/MistralService.js';
import { NvidiaService } from '../../../src/core/infrastructure/ai/llm/providers/nvidia/NvidiaService.js';
import { OpenRouterService } from '../../../src/core/infrastructure/ai/llm/providers/openrouter/OpenRouterService.js';
import { XAIService } from '../../../src/core/infrastructure/ai/llm/providers/xai/XAIService.js';
import { FoundryLocalService } from '../../../src/core/infrastructure/ai/llm/providers/foundry-local/FoundryLocalService.js';
import { CohereService } from '../../../src/core/infrastructure/ai/llm/providers/cohere/CohereService.js';
import { CloudflareService } from '../../../src/core/infrastructure/ai/llm/providers/cloudflare/CloudflareService.js';
import type { LLMSettings } from '../../../src/core/domain/models/llms/LLMSettings.js';
import type { ToolReference } from '../../../src/core/domain/models/tools/ToolReference.js';

const completion = {
  id: 'physical-request',
  object: 'chat.completion',
  choices: [{
    index: 0,
    finish_reason: 'stop', message: { role: 'assistant', content: 'Complete' }
  }],
  usage: {
    prompt_tokens: 100,
    completion_tokens: 40,
    total_tokens: 140,
    prompt_tokens_details: { cached_tokens: 60 },
    completion_tokens_details: { reasoning_tokens: 30 },
  }
};
const settings: LLMSettings = { maxTokens: 123, temperature: 0.2, topP: 0.8, reasoningEffort: 'high' };
const tools: ToolReference[] = [{ name: 'fixture_lookup' }];
const schemas = [{
  type: 'function' as const,
  function: {
    name: 'fixture_lookup',
    description: 'Read fixture',
    parameters: { type: 'object' as const, properties: {} }
  }
}];

describe('Legacy provider physical request policy', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);

    config.getString.returns('fixture-value');
    config.getString.withArgs('ai.llm.providers.foundry-local.endpoint').returns('http://fixture.local');
    config.getBoolean.returns(true);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const processor = sandbox.createStubInstance(ToolProcessor);

    processor.toTools.returns(schemas);
    const bodies: Record<string, unknown>[] = [];
    const cancellation = new AbortController();
    const fetch = sandbox.stub(globalThis, 'fetch').callsFake(async (url, init) => {
      if (String(url) === 'https://integrate.api.nvidia.com/v1/models') return Response.json({ data: [] });
      if (String(url).endsWith('/models/loaded')) return new Response(null, { status: 404 });

      if (String(url).endsWith('/openai/loadedmodels')) return Response.json(['fixture-model']);

      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      assert.equal(init?.signal, cancellation.signal);

      return Response.json(completion);
    });

    return { config, logger, processor, bodies, cancellation, fetch };
  }

  it('excludes the retired Lambda inference service from the built-in providers', () => {
    assert.equal(builtInLLMProviderIds.includes('lambdalabs'), false);
  });

  it('joins visible Mistral chunks and rejects a thinking-only reply without a tool', async () => {
    const f = fixture();
    const service = new MistralService(f.config, f.processor);
    const thinking = { type: 'thinking', thinking: [{ type: 'text', text: 'private' }] };
    const reply = (content: unknown[]) => Response.json({
      ...completion, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content, tool_calls: null } }],
    });
    f.fetch.onFirstCall().resolves(reply([thinking, { type: 'text', text: 'Hello' }, { type: 'text', text: ' world' }]));
    f.fetch.onSecondCall().resolves(reply([thinking]));
    const request = () => service.performRequest([], 'mistral/mistral-large-latest');
    assert.equal((await request()).choices[0].message.content, 'Hello world');
    await assert.rejects(request());
  });

  it('offers only loaded Foundry models and uses the matching runtime for management', async () => {
    const f = fixture();
    f.config.getString.withArgs('ai.llm.providers.foundry-local.endpoint').returns('http://fixture.local/');
    const service = new FoundryLocalService(f.logger, f.config, f.processor);
    const loaded = 'qwen-cpu:4';
    f.fetch.callsFake(async input => {
      const path = new URL(String(input)).pathname;
      if (path === '/models/loaded') return Response.json([loaded]);
      if (path === '/v1/models') return Response.json({ data: [{ id: loaded }, { id: 'available' }] });
      assert(['/models/load/qwen-cpu%3A4', '/models/unload/qwen-cpu%3A4'].includes(path));
      return new Response(null, { status: 204 });
    });
    assert.deepEqual((await service.getModels()).map(m => m.id), ['foundry-local/' + loaded]);
    assert.deepEqual((await service.listLocalModels()).map(m => m.providerModel), [loaded, 'available']);
    await service.loadModel(loaded);
    await service.unloadModel(loaded);
  });

  it('does not try a second Foundry management endpoint after an authorization failure', async () => {
    const f = fixture();
    const service = new FoundryLocalService(f.logger, f.config, f.processor);
    f.fetch.resolves(new Response(null, { status: 403 }));
    await assert.rejects(service.loadModel('model'), /HTTP 403/);
    sinon.assert.calledOnce(f.fetch);
  });

  for (const provider of ['deepseek', 'cerebras', 'mistral', 'nvidia', 'openrouter', 'xai', 'foundry-local'] as const) {
    it(`sends the effective output cap and tool schema through ${provider}, retaining actual usage`, async () => {
      const f = fixture();
      const service = provider === 'deepseek' ? new DeepSeekService(f.config, f.processor)
        : provider === 'cerebras' ? new CerebrasService(f.processor, f.config)
            : provider === 'mistral' ? new MistralService(f.config, f.processor)
              : provider === 'nvidia' ? new NvidiaService(f.config, f.processor)
                : provider === 'openrouter' ? new OpenRouterService(f.config, f.processor)
                  : provider === 'xai' ? new XAIService(f.processor, f.logger, f.config)
                    : new FoundryLocalService(f.logger, f.config, f.processor);

      if (provider === 'cerebras' || provider === 'openrouter') {
        const client = provider === 'cerebras' ? Reflect.get(service, 'cerebras') : Reflect.get(service, 'getClient').call(service);

        assert.equal(client.maxRetries, 0);
        sandbox.stub(client.chat.completions, 'create').callsFake(async (...args: unknown[]) => {
          f.bodies.push(args[0] as Record<string, unknown>);
          assert.equal((args[1] as { signal?: AbortSignal }).signal, f.cancellation.signal);

          return completion;
        });
      }

      const model = (await service.getModels())[0].id;
      const messages = [{ role: ChatCompletionRoles.User, content: 'Work' }];
      const response = service instanceof CerebrasService
        ? await service.getChatCompletion([{ role: 'user', content: 'Work' }], model, tools, settings, f.cancellation.signal)
        : service instanceof OpenRouterService
          ? await service.getChatCompletion([{ role: 'user', content: 'Work' }], model, tools, settings, f.cancellation.signal)
          : service instanceof MistralService
            ? await service.performRequest(messages, model, tools, settings, f.cancellation.signal)
            : await service.getChatCompletion(messages, model, tools, settings, f.cancellation.signal);

      assert.equal(f.bodies.length, 1);
      assert.equal(f.bodies[0][provider === 'cerebras' ? 'max_completion_tokens' : 'max_tokens'], 123);
      assert.equal(f.bodies[0].temperature, 0.2);
      assert.equal(f.bodies[0].top_p, 0.8);
      assert.deepEqual(f.bodies[0].tools, schemas);
      assert.equal(f.bodies[0].reasoningEffort, undefined);
      assert.equal(f.bodies[0].reasoning_effort, undefined);
      assert.deepEqual(response.usage, completion.usage);
    });
  }

  function sessionlessProviders() {
    const { config, logger } = fixture();
    const chat = sandbox.createStubInstance(ChatCompletionService);
    const transformer = new DefaultChatMessageTransformer();
    const mapper = new ChatCompletionMessageMapper();

    config.getNumber.returns(10);
    chat.getChatCompletion.resolves({
      object: 'chat.completion',
      choices: [{ index: 0, logprobs: null, finish_reason: 'stop', message: { role: 'assistant', content: 'Done' } }],
    });

    const needsDelegatedCap = [
      new CerebrasLLMProvider(logger, sandbox.createStubInstance(CerebrasService), chat, transformer, mapper, config),
      new XAILLMProvider(sandbox.createStubInstance(XAIService), chat, transformer, mapper, logger, config),
      new OpenRouterLLMProvider(logger, sandbox.createStubInstance(OpenRouterService), chat, transformer, mapper, config),
      new FoundryLocalLLMProvider(logger, sandbox.createStubInstance(FoundryLocalService), chat, transformer, mapper, config),
    ];
    const providers = [
      ...needsDelegatedCap,
      new MistralLLMProvider(sandbox.createStubInstance(MistralService), chat, transformer, mapper, logger, config),
      new NvidiaLLMProvider(sandbox.createStubInstance(NvidiaService), logger, chat, transformer, mapper, config),
    ];

    return { chat, providers, needsDelegatedCap };
  }

  it('forwards explicit output limits even without a durable execution session', async () => {
    const { chat, providers } = sessionlessProviders();

    for (const provider of providers) {
      chat.getChatCompletion.resetHistory();
      await provider.getResponse({ model: provider.id + '/fixture', messages: [], userId: 'owner', settings });

      sinon.assert.calledOnce(chat.getChatCompletion);
      assert.deepEqual(chat.getChatCompletion.firstCall.args[4], { maxTokens: 123 }, provider.id);
    }
  });

  it('keeps sessionless child requests within their reservation when no settings are supplied', async () => {
    const { chat, needsDelegatedCap } = sessionlessProviders();

    for (const provider of needsDelegatedCap) {
      chat.getChatCompletion.resetHistory();
      await provider.getResponse({
        model: provider.id + '/fixture', messages: [], userId: 'owner',
        toolExecutionContext: { userId: 'owner', subagentBudget: true },
      });

      sinon.assert.calledOnce(chat.getChatCompletion);
      assert.deepEqual(chat.getChatCompletion.firstCall.args[4], { maxTokens: 8_192 }, provider.id);
    }
  });

  it('uses the shared fallback for legacy routes without a reported output ceiling', async () => {
    const f = fixture();
    const { signal } = f.cancellation;

    await new DeepSeekService(f.config).getChatCompletion([], 'deepseek/deepseek-chat', [], undefined, signal);
    await new MistralService(f.config).performRequest([], 'mistral/mistral-large-latest', [], undefined, signal);
    await new XAIService(f.processor, f.logger, f.config).getChatCompletion([], 'xai/grok-4-0709', [], undefined, signal);

    assert.deepEqual(f.bodies.map(body => body.max_tokens), [8_192, 8_192, 8_192]);
  });

  for (const id of ['cohere', 'cloudflare'] as const) {
    it('uses the selected model and shared tool transport for ' + id + ' Runs', async () => {
      const f = fixture();
      const chat = sandbox.createStubInstance(ChatCompletionService);
      chat.getToolDefinitions.returns(schemas);
      chat.getChatCompletion.callsFake((request, history, model, selected, settings, signal) =>
        request(history, model, selected, settings, signal));
      const transformer = new DefaultChatMessageTransformer();
      const provider = id === 'cohere'
        ? new CohereLLMProvider(new CohereService(f.config), f.logger, transformer, sandbox.createStubInstance(ChatCompletionMessageMapper), f.config, chat)
        : new CloudflareLLMProvider(new CloudflareService(f.logger, f.config), transformer, new BasicChatMessageMapper(), f.logger, f.config, chat);
      const upstream = id === 'cohere' ? 'command-a-plus-05-2026' : '@cf/meta/llama-3.1-8b-instruct-fast';
      const model = provider.id + '/' + upstream;

      await provider.getResponse({ model, messages: [], userId: 'owner', runId: 'run', tools, abortSignal: f.cancellation.signal });

      sinon.assert.calledOnce(chat.getChatCompletion);
      assert.equal(f.fetch.firstCall.args[0], id === 'cohere'
        ? 'https://api.cohere.ai/compatibility/v1/chat/completions'
        : 'https://api.cloudflare.com/client/v4/accounts/fixture-value/ai/v1/chat/completions');
      assert.deepEqual(f.bodies[0].tools, schemas);
      assert.equal(f.bodies[0].model, upstream);
      assert.equal(f.bodies[0].max_tokens, id === 'cohere' ? 64_000 : 8_192);
    });
  }

  function cloudflareToolRun() {
    const f = fixture();
    const chat = sandbox.createStubInstance(ChatCompletionService);
    chat.getToolDefinitions.returns(schemas);
    chat.getChatCompletion.callsFake((request, history, model, selected, settings, signal) =>
      request(history, model, selected, settings, signal));
    const provider = new CloudflareLLMProvider(new CloudflareService(f.logger, f.config), new DefaultChatMessageTransformer(),
      new BasicChatMessageMapper(), f.logger, f.config, chat);
    const options = {
      model: 'cloudflare/@cf/openai/gpt-oss-20b', instructions: 'Keep the existing instructions.',
      messages: [], userId: 'owner', runId: 'run', tools: [{ name: 'code_workspace' }], abortSignal: f.cancellation.signal,
    };
    return { ...f, provider, options };
  }

  it('requests visible text after reporting only for Cloudflare GPT-OSS Code runs', async () => {
    const { provider, options, bodies } = cloudflareToolRun();
    const original = options.instructions;
    await provider.getResponse(options);
    await provider.getResponse({ ...options, tools });
    await provider.getResponse({ ...options, model: 'cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast' });
    const [code, ordinary, otherModel] = bodies.map(body => (body.messages as { content: string }[])[0].content);
    assert.ok(code.startsWith(original));
    assert.match(code, /nonempty final assistant message/);
    assert.equal(options.instructions, original);
    assert.equal(ordinary, original);
    assert.equal(otherModel, original);
  });

  it('still rejects a Cloudflare stop with only reasoning or whitespace instead of final text', async () => {
    const { provider, options, fetch } = cloudflareToolRun();
    for (const content of [null, '  ']) {
      fetch.resolves(Response.json({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content, reasoning: 'private' } }],
      }));
      await assert.rejects(provider.getResponse(options), { code: 'llm_response_incomplete' });
    }
    sinon.assert.calledTwice(fetch);
  });

  it('omits xAI tool choice when the request has no tool schemas', async () => {
    const f = fixture();
    f.processor.toTools.returns([]);
    const service = new XAIService(f.processor, f.logger, f.config);
    await service.getChatCompletion([], service.getModels()[0].id, [], settings, f.cancellation.signal);
    assert.equal(f.bodies[0].tool_choice, undefined);
    assert.equal(f.bodies[0].tools, undefined);
  });

  it('sends Cloudflare output caps without forwarding unsupported reasoning options', async () => {
    const f = fixture();
    const service = new CloudflareService(f.logger, f.config);

    await service.performRequest([], service.getModels()[0].id, f.cancellation.signal, settings);
    assert.equal(f.bodies[0].max_tokens, 123);
    assert.equal(f.bodies[0].temperature, 0.2);
    assert.equal(f.bodies[0].reasoning_effort, undefined);
  });

  it('rejects an unknown Cloudflare model before a physical provider request', async () => {
    const f = fixture();
    const service = new CloudflareService(f.logger, f.config);

    await assert.rejects(service.performRequest([], 'cloudflare/missing'), /Invalid model/);
    sinon.assert.notCalled(f.fetch);
  });

  it('returns only visible Command A+ text when Cohere sends thinking first', async () => {
    const f = fixture();
    const service = new CohereService(f.config);
    const provider = new CohereLLMProvider(service, f.logger, new DefaultChatMessageTransformer(),
      new ChatCompletionMessageMapper(), f.config, sandbox.createStubInstance(ChatCompletionService));
    const chat = sandbox.stub();
    sandbox.stub(Reflect.get(service, 'clientLoader'), 'getClient').resolves({ chat });
    const thinking = { type: 'thinking', thinking: 'private fixture' };
    chat.onFirstCall().resolves({ message: { content: [thinking, { type: 'text', text: 'Hello' }, { type: 'text', text: ' there.' }] } });
    chat.onSecondCall().resolves({ message: { content: [thinking] } });

    const url = 'https://fixture.invalid/blue.png';
    const options = { model: 'cohere/command-a-plus-05-2026', userId: 'owner', messages: [
      { role: 'user' as const, content: [{ type: 'image' as const, url }] },
    ] };
    assert.deepEqual(await provider.getResponse(options), { role: 'assistant', content: [{ type: 'text', text: 'Hello there.' }] });
    assert.equal(chat.firstCall.args[0].maxTokens, 64_000);
    assert.deepEqual(chat.firstCall.args[0].messages[0].content[1], { type: 'image_url', imageUrl: { url, detail: 'high' } });
    await assert.rejects(provider.getResponse(options), { code: 'llm_response_incomplete' });
  });

  it('bounds tool-free native Cohere child requests without explicit settings', async () => {
    const f = fixture();
    const service = new CohereService(f.config);
    const provider = new CohereLLMProvider(service, f.logger, new DefaultChatMessageTransformer(),
      new ChatCompletionMessageMapper(), f.config, sandbox.createStubInstance(ChatCompletionService));
    const chat = sandbox.stub().resolves({ message: { content: [{ type: 'text', text: 'Complete' }] } });
    sandbox.stub(Reflect.get(service, 'clientLoader'), 'getClient').resolves({ chat });

    await provider.getResponse({
      model: 'cohere/command-a-plus-05-2026', messages: [], userId: 'owner',
      toolExecutionContext: { userId: 'owner', subagentBudget: true },
    });

    sinon.assert.calledOnce(chat);
    assert.equal(chat.firstCall.args[0].maxTokens, 8_192);
  });

  it('sends Cohere native output settings, cancellation and zero hidden retries while retaining raw token usage', async () => {
    const f = fixture();
    const service = new CohereService(f.config);
    const response = {
      message: { content: [{ type: 'text', text: 'Complete' }] },
      usage: {
        tokens: { inputTokens: 100, outputTokens: 40 },
        billedUnits: { inputTokens: 90, outputTokens: 40 }
      }
    };
    const chat = sandbox.stub().resolves(response);
    const loader = Reflect.get(service, 'clientLoader');

    sandbox.stub(loader, 'getClient').resolves({ chat });
    assert.equal(await service.performRequest([], service.getModels()[0].id, undefined, f.cancellation.signal, settings), response);
    assert.deepEqual(chat.firstCall.args, [{
      messages: [],
      model: service.getModels()[0].providerModel,
      tools: undefined,
      maxTokens: 123,
      temperature: 0.2,
      p: 0.8
    }, { maxRetries: 0, abortSignal: f.cancellation.signal }]);
    sinon.assert.notCalled(f.fetch);
  });
});
