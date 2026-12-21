import 'reflect-metadata';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { AnthropicFoundry } from '@anthropic-ai/foundry-sdk';
import { ConfigService } from '@gaia-framework/config';
import sinon from 'sinon';
import { AnthropicService } from '../../../src/core/infrastructure/ai/llm/providers/anthropic/AnthropicService.js';
import { anthropicModelInfo } from '../../../src/core/infrastructure/ai/llm/providers/anthropic/AnthropicConfig.js';
import { AzureAnthropicService } from '../../../src/core/infrastructure/ai/llm/providers/azure/services/AzureAnthropicService.js';
import { getAzureModelInfo } from '../../../src/core/infrastructure/ai/llm/providers/azure/AzureConfig.js';
import { ToolProcessor } from '../../../src/core/infrastructure/ai/tools/processing/ToolProcessor.js';
import type { LLMInfo } from '../../../src/core/domain/models/llms/LLMInfo.js';

const prompt: Anthropic.Messages.MessageParam[] = [{ role: 'user', content: 'Return the fixture answer.' }];
const providerModel = 'claude-sonnet-4-6';
type BufferedService = AnthropicService | AzureAnthropicService;
type Provider = 'direct' | 'foundry';

function streamResponse(stopReason: string, toolReply: boolean): Response {
  const contentBlock = toolReply
    ? { type: 'tool_use', id: 'tool_fixture', name: 'fixture_tool', input: {} }
    : { type: 'text', text: '' };
  const delta = toolReply
    ? { type: 'input_json_delta', partial_json: '{"value":"391"}' }
    : { type: 'text_delta', text: '391' };
  const events = [
    {
      type: 'message_start', message: {
        id: 'msg_fixture', type: 'message', role: 'assistant', model: providerModel,
        content: [], stop_reason: null, stop_sequence: null,
        usage: { input_tokens: 4, output_tokens: 0 },
      },
    },
    { type: 'content_block_start', index: 0, content_block: contentBlock },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 2 } },
    { type: 'message_stop' },
  ];

  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

function createHarness(provider: Provider, sandbox: sinon.SinonSandbox, fetch: typeof globalThis.fetch) {
  const config = sandbox.createStubInstance(ConfigService);
  config.getString.returns('synthetic-api-key');
  config.getString.withArgs('ai.llm.providers.azure.project.endpoint').returns('https://fixture.services.ai.azure.com');
  config.getOptional.withArgs('ai.llm.providers.azure.deployments').returns({
    [providerModel]: { maxContextLength: 1_000_000, maxOutputTokens: 128_000, supportsTools: true, supportedApis: ['messages'] },
  });
  const tools = sandbox.createStubInstance(ToolProcessor);
  tools.getSchemasForTools.returns([{
    name: 'fixture_tool', description: 'Fixture tool', parameters: { type: 'object', properties: { value: { type: 'string' } } },
  }]);
  const logger = { debug: sandbox.stub(), info: sandbox.stub(), warn: sandbox.stub(), error: sandbox.stub() };
  let service: BufferedService;
  let client: Anthropic | AnthropicFoundry;
  let model: LLMInfo;

  if (provider === 'direct') {
    service = new AnthropicService(logger, tools, config);
    client = new Anthropic({ apiKey: 'synthetic-api-key', fetch, maxRetries: 0 });
    model = anthropicModelInfo.find(item => item.id === `anthropic/${providerModel}`)!;
  } else {
    service = new AzureAnthropicService(logger, tools, config);
    client = new AnthropicFoundry({ apiKey: 'synthetic-api-key', baseURL: 'https://fixture.services.ai.azure.com/anthropic/', fetch, maxRetries: 0 });
    model = getAzureModelInfo(config).find(item => item.id === `azure/${providerModel}`)!;
  }
  if (service instanceof AzureAnthropicService) {
    Reflect.set(service, 'getAnthropicClient', () => client);
  } else {
    Reflect.set(service, 'anthropic', client);
  }

  return { service, client, model };
}

function createReply(service: BufferedService, model: LLMInfo, tools: boolean, maxTokens?: number, signal?: AbortSignal) {
  if (tools) {
    return service.createToolMessage(prompt, model, [{ name: 'fixture_tool' }], 'Fixture instructions', maxTokens, signal);
  }

  return service.createMessage(prompt, model.id, 'Fixture instructions', maxTokens, signal);
}

for (const provider of ['direct', 'foundry'] as const) {
  describe(`${provider} Anthropic buffered installed-SDK transport without network`, () => {
    const sandbox = sinon.createSandbox();
    afterEach(() => sandbox.restore());

    for (const tools of [false, true]) {
      const kind = tools ? 'tool' : 'plain';

      it(`collects a ${kind} reply at a 32,768-token ceiling using streaming transport`, async () => {
        const fetch = sandbox.stub().callsFake((_input: unknown, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          assert.equal(body.stream, true);
          assert.equal(body.max_tokens, 32_768);
          assert.equal(body.system, 'Fixture instructions');
          assert.deepEqual(body.messages, prompt);
          assert.deepEqual(body.thinking, { type: 'adaptive' });
          assert.equal(Array.isArray(body.tools), tools);
          return Promise.resolve(streamResponse(tools ? 'tool_use' : 'end_turn', tools));
        });
        const { service, client, model } = createHarness(provider, sandbox, fetch);

        // The installed SDK rejects this ceiling on non-streaming create before reaching fetch.
        assert.throws(() => client.messages.create({ model: providerModel, messages: prompt, max_tokens: 32_768 }), /Streaming is required/);
        sinon.assert.notCalled(fetch);
        const streams = sandbox.spy(client.messages, 'stream');

        const reply = await createReply(service, model, tools, 32_768);

        sinon.assert.calledOnce(streams);
        assert.equal(streams.firstCall.returnValue.controller.signal.aborted, true);
        assert.equal(reply.stop_reason, tools ? 'tool_use' : 'end_turn');
        assert.equal(reply.usage.input_tokens, 4);
        assert.equal(reply.usage.output_tokens, 2);
        assert.deepEqual(reply.content, tools
          ? [{ type: 'tool_use', id: 'tool_fixture', name: 'fixture_tool', input: { value: '391' } }]
          : [{ type: 'text', text: '391' }]);
        sinon.assert.calledOnce(fetch);
        const url = String(fetch.firstCall.args[0]);
        assert.equal(url, provider === 'direct'
          ? 'https://api.anthropic.com/v1/messages'
          : 'https://fixture.services.ai.azure.com/anthropic/v1/messages');
      });

      it(`cleans up a ${kind} stream after collection fails`, async () => {
        const { service, client, model } = createHarness(provider, sandbox, sandbox.stub().rejects(new Error('Unexpected fetch')));
        const failure = new Error('Fixture stream failed');
        const stream = { finalMessage: sandbox.stub().rejects(failure), abort: sandbox.stub() };
        sandbox.stub(client.messages, 'stream').returns(stream as never);

        await assert.rejects(createReply(service, model, tools, 32_768), error => error === failure);

        sinon.assert.calledOnce(stream.abort);
      });

      it(`forwards cancellation and cleans up an interrupted ${kind} stream`, async () => {
        let requestStarted!: () => void;
        const started = new Promise<void>(resolve => { requestStarted = resolve; });
        const fetch = sandbox.stub().callsFake((_input: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
          requestStarted();
        }));
        const { service, client, model } = createHarness(provider, sandbox, fetch);
        const createStream = client.messages.stream.bind(client.messages);
        const abort = sandbox.spy();
        sandbox.stub(client.messages, 'stream').callsFake((params, options) => {
          const stream = createStream(params, options);
          const originalAbort = stream.abort.bind(stream);
          sandbox.stub(stream, 'abort').callsFake(() => { abort(); originalAbort(); });
          return stream;
        });
        const controller = new AbortController();
        const pending = createReply(service, model, tools, 32_768, controller.signal);
        await started;

        controller.abort();

        await assert.rejects(pending, Anthropic.APIUserAbortError);
        sinon.assert.calledOnce(abort);
        sinon.assert.calledOnce(fetch);
      });
    }

    it('uses the model maximum unless explicitly capped, with and without tools', async () => {
      const caps: unknown[] = [];
      const fetch = sandbox.stub().callsFake((_input: unknown, init?: RequestInit) => {
        caps.push((JSON.parse(String(init?.body)) as Record<string, unknown>).max_tokens);
        return Promise.resolve(streamResponse('end_turn', false));
      });
      const { service, model } = createHarness(provider, sandbox, fetch);

      for (const tools of [false, true]) {
        await createReply(service, model, tools);
        await createReply(service, model, tools, 4_096);
      }

      assert.equal(model.maxOutputTokens, 128_000);
      assert.deepEqual(caps, [128_000, 4_096, 128_000, 4_096]);
    });

    it('preserves a truncated stop reason for provider-level validation', async () => {
      const fetch = sandbox.stub().callsFake(() => Promise.resolve(streamResponse('max_tokens', false)));
      const { service, model } = createHarness(provider, sandbox, fetch);

      const reply = await createReply(service, model, false, 32_768);

      assert.equal(reply.stop_reason, 'max_tokens');
      assert.deepEqual(reply.content, [{ type: 'text', text: '391' }]);
    });
  });
}
