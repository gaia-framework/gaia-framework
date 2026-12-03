import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import sinon from 'sinon';
import Anthropic from '@anthropic-ai/sdk';
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { ConfigService } from '@gaia-framework/config';
import { AzureAnthropicService } from '../../../src/core/infrastructure/ai/llm/providers/azure/services/AzureAnthropicService.js';
import { AnthropicService } from '../../../src/core/infrastructure/ai/llm/providers/anthropic/AnthropicService.js';
import { ToolProcessor } from '../../../src/core/infrastructure/ai/tools/processing/ToolProcessor.js';
import type { LoggerService } from '../../../src/core/domain/ports/services/LoggerService.js';

const model = 'claude-opus-5';
const prompt = [{ role: 'user' as const, content: 'Return the fixture answer.' }];

function message(text: string) {
  return {
    id: 'msg_fixture', type: 'message', role: 'assistant', model,
    content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null,
    usage: { input_tokens: 4, output_tokens: 2 },
  };
}

function streamResponse(): string {
  const events = [
    { type: 'message_start', message: { ...message(''), content: [], stop_reason: null } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '391' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } },
    { type: 'message_stop' },
  ];

  return events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

for (const provider of ['anthropic', 'azure'] as const) {
  describe(`${provider} installed-SDK HTTP transport`, function () {
    this.timeout(10_000);

    let server: Server;
    let sandbox: sinon.SinonSandbox;
    let service: AzureAnthropicService | AnthropicService;
    let logger: sinon.SinonStubbedInstance<LoggerService>;
    let status: number;
    let requests: Array<{
      url?: string;
      key?: string | string[];
      authorization?: string;
      version?: string | string[];
      body: Record<string, unknown>;
    }>;
    let previousBaseURL: string | undefined;
    let config: sinon.SinonStubbedInstance<ConfigService>;

    beforeEach(async () => {
      sandbox = sinon.createSandbox();
      previousBaseURL = process.env.ANTHROPIC_BASE_URL;
      requests = [];
      status = 200;
      server = createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));

        const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
        requests.push({
          url: request.url,
          key: request.headers['x-api-key'],
          authorization: request.headers.authorization,
          version: request.headers['anthropic-version'],
          body,
        });

        if (status !== 200) {
          response.writeHead(status, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'Fixture denied' } }));
          return;
        }

        response.writeHead(200, { 'content-type': body.stream ? 'text/event-stream' : 'application/json' });
        response.end(body.stream ? streamResponse() : JSON.stringify(message('391')));
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

      const address = server.address() as AddressInfo;
      process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${address.port}`;
      config = sandbox.createStubInstance(ConfigService);
      config.getString.withArgs('ai.llm.providers.azure.project.endpoint').returns(`http://127.0.0.1:${address.port}`);
      config.getString.withArgs('ai.llm.providers.azure.project.apiKey').returns('synthetic-foundry-key');
      config.getString.withArgs('ai.llm.providers.anthropic.apiKey').returns('synthetic-direct-key');
      config.getOptional.withArgs('ai.llm.providers.azure.deployments').returns({
        [model]: {},
        'team-claude': { template: 'claude-opus-5-5', deploymentName: 'released-claude' },
      });
      logger = {
        info: sandbox.stub(), warn: sandbox.stub(), error: sandbox.stub(),
        debug: sandbox.stub(),
      };
      const tools = sandbox.createStubInstance(ToolProcessor);
      tools.getSchemasForTools.returns([{
        name: 'lookup',
        description: 'Read a synthetic value.',
        parameters: { type: 'object', properties: {} },
      }]);
      service = provider === 'azure'
        ? new AzureAnthropicService(logger, tools, config)
        : new AnthropicService(logger, tools, config);
    });

    afterEach(async () => {
      server?.closeAllConnections();
      if (server) await new Promise<void>(resolve => server.close(() => resolve()));
      sandbox.restore();
      if (previousBaseURL === undefined) delete process.env.ANTHROPIC_BASE_URL;
      else process.env.ANTHROPIC_BASE_URL = previousBaseURL;
    });

    it('sends the new API version with the platform-specific credential', async () => {
      const reply = await service.createMessage(prompt, `${provider}/${model}`, undefined, 256);

      assert.deepEqual(reply.content, [{ type: 'text', text: '391' }]);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].url, provider === 'azure' ? '/anthropic/v1/messages' : '/v1/messages');
      assert.equal(requests[0].version, '2026-10-21');
      assert.equal(requests[0].key, provider === 'azure' ? 'synthetic-foundry-key' : undefined);
      assert.equal(requests[0].authorization, provider === 'anthropic' ? 'Bearer synthetic-direct-key' : undefined);
      assert.equal(requests[0].body.model, model);
      assert.equal(requests[0].body.max_tokens, 256);
      assert.deepEqual(requests[0].body.messages, prompt);
      assertNoSamplingParameters();
    });

    if (provider === 'azure') {
      it('keeps credentials and endpoint paths isolated when two aliases use the same Claude deployment', async () => {
        const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const azure = service as AzureAnthropicService;
        config.getOptional.withArgs('ai.llm.providers.azure.connections').returns({
          a: { endpoint: root + '/a', apiKey: 'key-a' },
          b: { endpoint: root + '/b', apiKey: 'key-b' },
        });
        config.getOptional.withArgs('ai.llm.providers.azure.deployments').returns({
          first: { template: model, deploymentName: 'shared', connection: 'a' },
          second: { template: model, deploymentName: 'shared', connection: 'b' },
        });

        await azure.createMessage(prompt, 'azure/first');
        await azure.createMessageStream(prompt, 'azure/second').finalMessage();
        await azure.summarizeContext(prompt, { id: 'azure/first', providerModel: 'shared' } as never, 'Summarize', 256);
        assert.deepEqual(requests.map(r => [r.url, r.key, r.body.model]), [
          ['/a/anthropic/v1/messages', 'key-a', 'shared'],
          ['/b/anthropic/v1/messages', 'key-b', 'shared'],
          ['/a/anthropic/v1/messages', 'key-a', 'shared'],
        ]);
      });
    }

    it('assembles streamed message events without losing text', async () => {
      const reply = await service.createMessageStream(prompt, `${provider}/${model}`, undefined, 256).finalMessage();

      assert.deepEqual(reply.content, [{ type: 'text', text: '391' }]);
      assert.equal(reply.stop_reason, 'end_turn');
      assert.equal(requests.length, 1);
      assert.equal(requests[0].body.stream, true);
      assert.equal(requests[0].version, '2026-10-21');
      assertNoSamplingParameters();
    });

    it('requests visible adaptive thinking for Opus 5.5, including aliased Foundry deployments', async () => {
      const modelId = provider === 'azure' ? 'azure/team-claude' : 'anthropic/claude-opus-5-5';

      await service.createMessageStream(prompt, modelId, 'Keep progress visible.', 256).finalMessage();

      assert.equal(requests[0].body.model, provider === 'azure' ? 'released-claude' : 'claude-opus-5-5');
      assert.deepEqual(requests[0].body.thinking, { type: 'adaptive', display: 'summarized' });
      assert.equal(requests[0].body.system, 'Keep progress visible.');
      assertNoSamplingParameters();
    });

    for (const streaming of [false, true]) {
      it(`keeps tools and instructions without sampling parameters (${streaming ? 'stream' : 'response'})`, async () => {
        const modelInfo = {
          id: `${provider}/${model}`, providerModel: model, displayName: model,
          provider, type: 'llm' as const,
          defaultSettings: { temperature: 0.2, topP: 0.5, maxTokens: 256 },
        };
        const args = [prompt, modelInfo, [{ name: 'lookup' }], 'Use the fixture tool.', 256] as const;

        if (streaming) await service.createToolMessageStream(...args).finalMessage();
        else await service.createToolMessage(...args);

        assert.equal(requests.length, 1);
        assert.equal(requests[0].version, '2026-10-21');
        assert.equal(requests[0].body.system, 'Use the fixture tool.');
        assert.deepEqual(requests[0].body.tools, [{
          name: 'lookup', description: 'Read a synthetic value.',
          input_schema: { type: 'object', properties: {} },
        }]);
        assertNoSamplingParameters();
      });
    }

    it('rejects authentication failures without logging provider credentials', async () => {
      status = 401;

      await assert.rejects(service.createMessage(prompt, `${provider}/${model}`), { status: 401 });

      assert.equal(requests.length, 1);
      assert.equal(logger.error.callCount, 1);
      assert(!JSON.stringify(logger.error.firstCall.args).includes('synthetic-foundry-key'));
      assert(!JSON.stringify(logger.error.firstCall.args).includes('synthetic-direct-key'));
    });

    it('exports completed SDK spans without credentials or message content by default', async () => {
      await service.createMessage(prompt, `${provider}/${model}`, undefined, 256);
      const client: unknown = provider === 'azure' ? Reflect.get(service, 'getAnthropicClient').call(service, `azure/${model}`) : Reflect.get(service, 'anthropic');
      assert(client instanceof Anthropic);
      const exporter = new InMemorySpanExporter();
      const tracerProvider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
      const tracedClient = client.withOptions({ openTelemetry: { tracerProvider } });
      if (provider === 'azure') Reflect.set(service, 'getAnthropicClient', () => tracedClient);
      else Reflect.set(service, 'anthropic', tracedClient);

      try {
        await service.createMessage(prompt, `${provider}/${model}`, undefined, 256);
        await service.createMessageStream(prompt, `${provider}/${model}`, undefined, 256).finalMessage();
        await tracerProvider.forceFlush();
        const spans = exporter.getFinishedSpans();

        assert.equal(spans.length, 2);
        assert(spans.every(span => span.attributes['gen_ai.request.model'] === model));
        const recorded = JSON.stringify(spans.map(span => span.attributes));
        for (const secret of ['synthetic-direct-key', 'synthetic-foundry-key', prompt[0].content]) {
          assert(!recorded.includes(secret));
        }
        assert.equal(tracedClient.openTelemetry.traces.contentMode, 'metadata_only');
      } finally {
        await tracerProvider.shutdown();
      }
    });

    function assertNoSamplingParameters(): void {
      for (const field of ['temperature', 'top_p', 'top_k']) {
        assert.equal(Object.hasOwn(requests[0].body, field), false);
      }
    }
  });
}
