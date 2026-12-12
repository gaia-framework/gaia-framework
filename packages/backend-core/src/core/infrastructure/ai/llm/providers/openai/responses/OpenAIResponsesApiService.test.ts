import type { ContentMediaService } from '../../../../../../domain/ports/services/media/ContentMediaService.js';
import { OpenAIConversationMedia } from './OpenAIConversationMedia.js';
import { OpenAIVideoReader } from './OpenAIVideoReader.js';
import { decodeOpenAIResponsesCheckpointItems } from './OpenAIResponsesCheckpointCodec.js';
import { flushLatencyDiagnostics } from "../../../../../../../shared/utils/diagnostics/LatencyDiagnostics.js";
import { createHash } from 'node:crypto';
import { ToolProcessor } from '../../../../tools/processing/ToolProcessor.js';
import { readVoiceToolReceipt } from "../../../../../../domain/models/voice/VoiceToolReceipt.js";
import { DefaultToolExecutor } from '../../../../tools/executors/DefaultToolExecutor.js';
import { expect } from "chai";
import sinon from "sinon";
import OpenAI from "openai";
import { OpenAIClient } from '../OpenAIClient.js';
import { OpenAIResponsesApiService } from "./OpenAIResponsesApiService.js";
import { getAzureModelInfo } from "../../azure/AzureConfig.js";
import { ConfigService } from "@gaia-framework/config";
import { WinstonLoggerService } from "../../../../../services/logging/WinstonLoggerService.js";
import { OperationCancelledError } from "../../../../../../domain/errors/OperationCancelledError.js";
import { LLMResponseIncompleteError } from "../../../../../../domain/errors/LLMResponseIncompleteError.js";
import { TOOL_CORRECTION_INSTRUCTION } from "../../../../tools/executors/ToolExecutionFailure.js";
import { ResponsesApiStreamService } from "../../../../../services/chat/ResponsesApiStreamService.js";
import type { LLMExecutionEvent } from "../../../../../../domain/models/messages/MessageEvent.js";
import { webToolSchemas } from '../../../../tools/implementations/web/webToolSchemas.js';
import * as chai from "chai";
import chaiAsPromised from "chai-as-promised";
chai.use(chaiAsPromised);

const makeConfigService = (parallelToolCallsEnabled = true, maxToolCallIterations = 3) => ({
  getNumber: sinon.stub().returns(maxToolCallIterations),
  getOptional: sinon.stub().callsFake((key: string) => {
    if (key === "toolApprovals.parallelToolCalls.enabled")
      return parallelToolCallsEnabled;

    return undefined;
  }),
});

const testPromptTemplates = {
  defaultSystemMessage: "test system prompt",
  memoryMessagePrefix: "test memory prompt",
  conversationRecapInstructions: "test recap prompt",
} as const;

const makeToolInvocationService = () => ({
  recordProviderToolInvocation: sinon.stub().callsFake(async ({ providerToolCallId, functionName, status }: any) => ({
    type: "tool_invocation",
    toolInvocationId: `ti-${providerToolCallId}`,
    toolId: functionName,
    functionName,
    status: status ?? "started",
  })),
  updateProviderToolInvocation: sinon.stub().callsFake(async ({ providerToolCallId, functionName, status }: any) => ({
    type: "tool_invocation",
    toolInvocationId: `ti-${providerToolCallId}`,
    toolId: functionName,
    functionName,
    status,
  })),
  pruneProviderRefsForTerminalRuns: sinon.stub(),
});

describe("OpenAIResponsesApiService", () => {
  it('keeps segment analysis inside the chat output allowance', async () => {
    const sandbox = sinon.createSandbox();

    try {
      const create = sandbox.stub().resolves({ status: 'completed', output_text: 'Speech at 2s' });
      const service = new OpenAIResponsesApiService(
        sandbox.createStubInstance(WinstonLoggerService), { responses: { create } } as unknown as OpenAI,
        sandbox.createStubInstance(DefaultToolExecutor), sandbox.createStubInstance(ToolProcessor),
        sandbox.createStubInstance(ConfigService), testPromptTemplates,
      );
      await service.analyzeRecording({
        model: 'openai/gpt-6.3-astra', userId: 'owner', messages: [], settings: { maxTokens: 512 },
      }, 'data:audio/wav;base64,YQ==', 0, 10, 'When does speech start?');

      expect(create.firstCall.args[0].max_output_tokens).to.equal(512);
    } finally {
      sandbox.restore();
    }
  });

  it('scopes the first hosted upload and follow-ups to the current credential, including after rotation', async () => {
    const sandbox = sinon.createSandbox();

    try {
      const config = sandbox.createStubInstance(ConfigService);
      const key = config.getString.withArgs('ai.llm.providers.openai.apiKey');
      key.returns('fixture-a');
      const events: string[] = [];
      const client = new OpenAIClient({
        apiKey: async () => config.getString('ai.llm.providers.openai.apiKey'),
        baseURL: 'https://provider.invalid/v1',
        fetch: async (url, init) => {
          if (String(url) === 'data:,') return new Response();

          const auth = new Headers(init?.headers).get('authorization');
          if (String(url).endsWith('/responses')) {
            events.push(`respond ${auth}`);
            return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
          }

          events.push(`${init?.method} ${auth}`);
          return Response.json({ id: 'file-1', expires_at: Math.floor(Date.now() / 1000) + 3600 });
        },
      });
      const processor = sandbox.createStubInstance(ToolProcessor);
      processor.toTools.returns([]);
      const service = new OpenAIResponsesApiService(
        sandbox.createStubInstance(WinstonLoggerService), client, sandbox.createStubInstance(DefaultToolExecutor),
        processor, config, testPromptTemplates,
      );
      const content = {
        resolveContentMedia: sandbox.stub().resolves([{ type: 'video', mediaId: 'original' }]),
        readChatVideo: sandbox.stub().resolves(Buffer.from([1, 2, 3])),
      } as unknown as ContentMediaService;

      for (const credential of ['fixture-a', 'fixture-a', 'fixture-b']) {
        key.returns(credential);
        const media = new OpenAIConversationMedia('owner', content, 'server');
        const stream = await service.getResponseStream({
          model: 'openai/gpt-6.3-astra',
          messages: [{ role: 'user', content: [{ type: 'input_video_reference', execution: 'client', video_id: 'original' }] }],
        }, { media });

        for await (const _event of stream) { /* consume the owned fixture */ }
      }

      expect(events).to.deep.equal([
        'POST Bearer fixture-a', 'respond Bearer fixture-a',
        'GET Bearer fixture-a', 'respond Bearer fixture-a',
        'POST Bearer fixture-b', 'respond Bearer fixture-b',
      ]);
    } finally {
      sandbox.restore();
    }
  });

  for (const asynchronousRootKey of [false, true]) {
    it(`preserves the original empty canonical URL plus alias policy with a ${asynchronousRootKey ? 'dynamic' : 'static'} root key`, async () => {
      const sandbox = sinon.createSandbox();

      try {
        const fetch = sandbox.stub(globalThis, 'fetch').resolves(new Response(
          'data: {"type":"response.completed","response":{"id":"offline","output":[]}}\n\ndata: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        ));
        const credentials = sandbox.stub().resolves('resolved-root-key');
        const client = new OpenAIClient({
          apiKey: asynchronousRootKey ? credentials : 'static-root-key',
          baseURL: 'https://root.invalid/v1',
          defaultHeaders: { 'x-root-only': 'root' },
        });
        const processor = sandbox.createStubInstance(ToolProcessor);

        processor.toTools.returns([]);

        const service = new OpenAIResponsesApiService(
          sandbox.createStubInstance(WinstonLoggerService), client,
          sandbox.createStubInstance(DefaultToolExecutor), processor, sandbox.createStubInstance(ConfigService), testPromptTemplates,
        );
        const response = service.getResponseStream({ messages: [], model: 'openai/gpt-6-astra' }, {
          baseURL: '', baseUrl: 'https://override.invalid/v1',
        });

        if (asynchronousRootKey) {
          await expect(response).to.be.rejectedWith('Missing credentials');
          sinon.assert.notCalled(fetch);
        } else {
          for await (const _event of await response) { /* consume the owned fixture */ }

          sinon.assert.calledOnce(fetch);
          expect(String(fetch.firstCall.args[0])).to.equal('https://api.openai.com/v1/responses');

          const headers = new Headers(fetch.firstCall.args[1]?.headers);

          expect(headers.get('authorization')).to.equal('Bearer static-root-key');
          expect(headers.get('x-root-only')).to.be.null;
        }

        sinon.assert.notCalled(credentials);
      } finally {
        sandbox.restore();
      }
    });
  }

  for (const streaming of [false, true]) {
    it(`does not forward an asynchronous root key on a baseURL-only override (${streaming ? 'stream' : 'context'})`, async () => {
      const sandbox = sinon.createSandbox();

      try {
        const credentials = sandbox.stub().resolves('must-not-resolve');
        const client = new OpenAIClient({ apiKey: credentials });
        const service = new OpenAIResponsesApiService(
          sandbox.createStubInstance(WinstonLoggerService), client,
          sandbox.createStubInstance(DefaultToolExecutor), sandbox.createStubInstance(ToolProcessor), sandbox.createStubInstance(ConfigService), testPromptTemplates,
        );
        const params = { messages: [], model: 'openai/gpt-6-astra', userId: 'fixture-owner' };
        const options = { baseURL: 'https://override.invalid/v1' };

        if (streaming) {
          await expect(service.getResponseStream(params, options)).to.be.rejectedWith('Missing credentials');
        } else {
          expect(() => service.createContextAdapter(params, options)).to.throw('Missing credentials');
        }

        sinon.assert.notCalled(credentials);
      } finally {
        sandbox.restore();
      }
    });

    for (const override of ['none', 'apiKey', 'baseURL', 'timeout', 'maxRetries', 'logLevel'] as const) {
      it(`preserves the bounded client and credential policy for ${override} overrides (${streaming ? 'stream' : 'context'})`, async () => {
        const sandbox = sinon.createSandbox();

        try {
          const fetch = sandbox.stub(globalThis, 'fetch').callsFake(async (_url, init) => {
            const request = JSON.parse(String(init?.body));

            return request.stream
              ? new Response('data: {"type":"response.completed","response":{"id":"done","output":[]}}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
              : new Response('{"object":"response.compaction","output":[]}', { headers: { 'content-type': 'application/json' } });
          });
          const credentials = sandbox.stub().resolves('resolved-root-key');
          const client = new OpenAIClient({
            apiKey: override === 'baseURL' ? 'static-root-key' : credentials, baseURL: 'https://root.invalid/v1', timeout: 321, maxRetries: 1,
            defaultHeaders: { 'x-root-only': 'root' },
          });
          const originalPublicKey = client.apiKey;
          const options = {
            none: {}, apiKey: { apiKey: 'override-key' }, baseURL: { baseURL: 'https://override.invalid/v1' },
            timeout: { timeout: 123 }, maxRetries: { maxRetries: 0 }, logLevel: { logLevel: 'off' as const },
          }[override];
          const dispatch = sandbox.spy(OpenAIClient.prototype, 'fetchWithTimeout');
          const clones = sandbox.spy(client, 'withOptions');
          const processor = sandbox.createStubInstance(ToolProcessor);

          processor.toTools.returns([]);

          const service = new OpenAIResponsesApiService(
            sandbox.createStubInstance(WinstonLoggerService), client,
            sandbox.createStubInstance(DefaultToolExecutor), processor, sandbox.createStubInstance(ConfigService), testPromptTemplates,
          );
          const params = { messages: [], model: 'openai/gpt-6-astra', userId: 'fixture-owner' };

          if (streaming) {
            const stream = await service.getResponseStream(params, options);

            for await (const _event of stream) { /* consume the owned fixture */ }
          } else {
            await service.createContextAdapter(params, options).compact([], 100);
          }

          sinon.assert.calledOnce(dispatch);

          const dispatchedClient = dispatch.firstCall.thisValue as OpenAIClient;
          const identityOverride = override === 'apiKey' || override === 'baseURL';

          expect(dispatchedClient).to.be.instanceOf(OpenAIClient);
          expect(dispatchedClient.timeout).to.equal(override === 'timeout' ? 123 : identityOverride ? OpenAI.DEFAULT_TIMEOUT : 321);
          expect(dispatchedClient.maxRetries).to.equal(override === 'maxRetries' ? 0 : identityOverride ? 2 : 1);
          expect(dispatchedClient.logLevel).to.equal(override === 'logLevel' ? 'off' : 'warn');

          const headers = new Headers(fetch.firstCall.args[1]?.headers);

          expect(headers.get('authorization')).to.equal(`Bearer ${override === 'apiKey' ? 'override-key' : override === 'baseURL' ? originalPublicKey : 'resolved-root-key'}`);
          expect(headers.get('x-root-only')).to.equal(identityOverride ? null : 'root');
          expect(String(fetch.firstCall.args[0])).to.include(override === 'baseURL' ? 'https://override.invalid/v1/' : 'https://root.invalid/v1/');
          expect(credentials.callCount).to.equal(identityOverride ? 0 : 1);
          expect(clones.callCount).to.equal(override === 'none' || identityOverride ? 0 : 1);
        } finally {
          sandbox.restore();
        }
      });
    }
  }

  it('uses a capped accounted summary and settles its physical usage instead of native uncapped compaction', async () => {
    const sandbox = sinon.createSandbox();

    try {
      const processor = sandbox.createStubInstance(ToolProcessor);

      processor.toTools.returns([]);
      const summary = {
        objective: 'Retain the marker',
        constraints: [],
        decisions: [],
        completedWork: [],
        remainingWork: [],
        resources: ['marker']
      };
      const fetch = sandbox.stub(globalThis, 'fetch').resolves(new Response(JSON.stringify({
        id: 'summary-response',
        object: 'response',
        status: 'completed',
        model: 'production-sol',
        output: [{
          type: 'message',
          id: 'summary-message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: JSON.stringify(summary), annotations: [] }]
        }],
        usage: { input_tokens: 50, output_tokens: 10, total_tokens: 60 },
      }), { headers: { 'content-type': 'application/json' } }));
      const settle = sandbox.stub().resolves();
      const reserve = sandbox.stub().resolves(settle);
      const config = sandbox.createStubInstance(ConfigService);

      config.getNumber.returns(3);
      const service = new OpenAIResponsesApiService(sandbox.createStubInstance(WinstonLoggerService), new OpenAI({ apiKey: 'public-test-key' }),
        sandbox.createStubInstance(DefaultToolExecutor), processor, config, testPromptTemplates);
      const summaryCounter = sandbox.stub().returns(1000);
      const adapter = service.createContextAdapter({
        messages: [],
        model: 'azure/team-sol',
        userId: 'owner',
        settings: { maxTokens: 4096 },
        toolExecutionContext: {
          userId: 'owner',
          execution: { version: 1, durable: true, maxToolCallRounds: null },
          reserveAdditionalModelRequest: reserve
        }
      },
        {
          apiKey: 'azure-test-key',
          baseURL: 'https://example.services.ai.azure.com/openai/v1/',
          inputTokenCounter: summaryCounter
        },
        [{
          id: 'azure/team-sol',
          providerModel: 'production-sol',
          displayName: 'Team Sol',
          provider: 'Azure',
          type: 'llm',
          maxContextLength: 64000,
          maxOutputTokens: 4096
        }]);
      const input = Array.from({ length: 5 }, () => ({ role: 'user' as const, content: 'Retain marker in history' }));
      const compacted = await adapter.compact(input, 3000, undefined, 64000);

      expect(compacted.some(item => 'role' in item && item.role === 'assistant')).to.equal(true);
      expect(summaryCounter.getCalls().some(call => call.args[0].text?.format?.name === 'context_summary')).to.equal(true);
      sinon.assert.calledOnceWithExactly(reserve, 2000);
      sinon.assert.calledOnce(fetch);
      expect(String(fetch.firstCall.args[0])).to.equal('https://example.services.ai.azure.com/openai/v1/responses');
      expect(JSON.parse(String(fetch.firstCall.args[1]?.body))).to.include({ model: 'production-sol', max_output_tokens: 2000 });
      sinon.assert.calledOnceWithExactly(settle, {
        inputTokens: 50,
        outputTokens: 10,
        cachedInputTokens: undefined,
        reasoningOutputTokens: undefined
      });
      sinon.assert.callOrder(reserve, fetch, settle);
    } finally {
      sandbox.restore();
    }
  });

  it("binds explicit context estimation and native compaction to an Azure deployment", async () => {
    const sandbox = sinon.createSandbox();

    try {
      const processor = sandbox.createStubInstance(ToolProcessor);

      processor.toTools.returns([]);

      const counter = sandbox.stub().returns(321);
      const canonical = [{ type: 'compaction', id: 'compact_1', encrypted_content: 'opaque' }];
      const fetch = sandbox.stub(globalThis, 'fetch').resolves(new Response(JSON.stringify({
        object: 'response.compaction', output: canonical,
      }), { headers: { 'content-type': 'application/json' } }));
      const service = new OpenAIResponsesApiService(
        sandbox.createStubInstance(WinstonLoggerService), new OpenAI({ apiKey: 'public-test-key' }),
        sandbox.createStubInstance(DefaultToolExecutor), processor, sandbox.createStubInstance(ConfigService), testPromptTemplates,
      );
      const adapter = service.createContextAdapter({
        messages: [],
        model: 'azure/team-sol',
        userId: 'owner',
        instructions: 'Keep objective',
        settings: { maxTokens: 2048 },
      }, {
        apiKey: 'azure-test-key',
        baseURL: 'https://example.services.ai.azure.com/openai/v1/',
        inputTokenCounter: counter,
      }, [{
        id: 'azure/team-sol',
        providerModel: 'production-sol',
        displayName: 'Team Sol',
        provider: 'Azure',
        type: 'llm',
        maxContextLength: 64000
      }]);
      const input = [{ role: 'user' as const, content: 'Original task' }];

      expect(await adapter.countTokens(input)).to.equal(321);
      sinon.assert.notCalled(fetch);
      expect(counter.firstCall.args[0]).to.include({ model: 'production-sol' });
      expect(counter.firstCall.args[0].instructions).to.include('Keep objective');
      expect(adapter.contextWindowTokens).to.equal(64000);
      expect(adapter.reservedOutputTokens).to.equal(2048);
      expect(await adapter.compact(input, 1000)).to.deep.equal(canonical);
      sinon.assert.calledOnce(fetch);
      expect(String(fetch.firstCall.args[0])).to.equal('https://example.services.ai.azure.com/openai/v1/responses/compact');
      expect(JSON.parse(String(fetch.firstCall.args[1]?.body))).to.include({ model: 'production-sol' });
    } finally {
      sandbox.restore();
    }
  });

  let previousDiagnostics: string | undefined;

  beforeEach(() => {
    previousDiagnostics = process.env.GAIA_LATENCY_DIAGNOSTICS;
    process.env.GAIA_LATENCY_DIAGNOSTICS = "true";
  });

  afterEach(() => {
    flushLatencyDiagnostics();

    if (previousDiagnostics === undefined)
      delete process.env.GAIA_LATENCY_DIAGNOSTICS;
    else process.env.GAIA_LATENCY_DIAGNOSTICS = previousDiagnostics;
  });

  for (const diagnosticsEnabled of [true, false]) {
    it(`observes only the final submitted request shape with diagnostics ${diagnosticsEnabled}`, async () => {
      const sandbox = sinon.createSandbox();

      process.env.GAIA_LATENCY_DIAGNOSTICS = String(diagnosticsEnabled);

      try {
        const logger = sandbox.createStubInstance(WinstonLoggerService);
        const processor = sandbox.createStubInstance(ToolProcessor);

        processor.toTools.returns([]);

        const config = sandbox.createStubInstance(ConfigService);
        const finalTools = [{
          type: 'function' as const,
          name: 'PRIVATE_FUNCTION',
          parameters: { private: 'PRIVATE_SCHEMA' },
          strict: false
        }];
        let submitted: Record<string, unknown> | undefined;
        const fetch = sandbox.stub(globalThis, 'fetch').callsFake(async (_url, init) => {
          submitted = JSON.parse(String(init?.body)) as Record<string, unknown>;

          return new Response('data: {"type":"response.completed","response":{"output":[]}}\n\n', {
            headers: { 'content-type': 'text/event-stream' },
          });
        });
        const service = new OpenAIResponsesApiService(
          logger, new OpenAI({ apiKey: 'test-key' }), sandbox.createStubInstance(DefaultToolExecutor),
          processor, config, testPromptTemplates,
        );
        const stream = await service.getResponseStream({
          model: 'openai/gpt-6-astra',
          messages: [],
          runId: 'request-owner',
        }, {
          requestPolicy: request => ({
            ...request,
            tools: finalTools,
            tool_choice: 'required'
          }),
        });
        const received = [];

        for await (const event of stream)
          received.push(event);

        flushLatencyDiagnostics();

        sinon.assert.calledOnce(fetch);
        expect(submitted).to.include({ stream: true, tool_choice: 'required' });
        expect(submitted?.tools).to.deep.equal(finalTools);
        expect(received).to.have.length(1);

        const shapes = logger.info.args.map(([, fields]) => fields).filter(fields => fields?.stage === 'model.request.shape');

        expect(shapes).to.have.length(diagnosticsEnabled ? 1 : 0);

        if (diagnosticsEnabled) {
          expect(shapes[0]).to.include({
            runId: 'request-owner',
            toolCount: 1,
            toolChoice: 'required',
            toolSchemaHash: createHash('sha256').update(JSON.stringify(submitted?.tools)).digest('hex'),
          });
          expect(JSON.stringify(shapes)).not.to.contain('PRIVATE_');
        }
      } finally {
        sandbox.restore();
      }
    });
  }

  for (const options of [
    { baseURL: 'https://custom.example/v1' },
    { baseUrl: 'https://custom.example/v1' },
    { baseURL: 'https://custom.example/v1', baseUrl: 'https://legacy.example/v1' },
  ]) {
    it(`honors streaming endpoint options ${JSON.stringify(options)} without an API key override`, async () => {
      const sandbox = sinon.createSandbox();

      try {
        const request = sandbox.stub(globalThis, 'fetch').callsFake(async (url, init) => {
          expect(String(url)).to.equal('https://custom.example/v1/responses');
          expect(new Headers(init?.headers).get('authorization')).to.equal('Bearer original-test-key');

          return new Response('data: {"type":"response.completed","response":{"output":[]}}\n\n', {
            headers: { 'content-type': 'text/event-stream' },
          });
        });
        const service = new OpenAIResponsesApiService(
          sandbox.createStubInstance(WinstonLoggerService),
          new OpenAI({ apiKey: 'original-test-key' }),
          { execute: sandbox.stub() } as any,
          { toTools: sandbox.stub().returns([]) } as any,
          makeConfigService() as any,
          testPromptTemplates,
        );
        const stream = await service.getResponseStream({ model: 'openai/gpt-6-astra', messages: [] }, options);

        for await (const _event of stream) { /* consume */ }

        sinon.assert.calledOnce(request);
      } finally {
        sandbox.restore();
      }
    });
  }

  for (const mode of ['response', 'stream'] as const) {
    it(`continues client video reads and routes only the function through GAIA approvals (${mode})`, async () => {
      const media = new OpenAIConversationMedia('owner');
      const messages: OpenAI.Responses.ResponseInput = [{ role: 'user', content: [{ type: 'input_text', text: 'Check this' }] }];
      media.attach([{ role: 'user', content: [{ type: 'video', url: new Uint8Array([1]), mediaId: 'clip' }] }], messages);

      const calls = [
        [{ type: 'video_metadata_call', execution: 'client', call_id: 'metadata', video_id: 'clip', id: 'meta' }],
        [
          { type: 'video_read_call', execution: 'client', call_id: 'read', video_id: 'clip', id: 'read-id',
            status: 'completed', start_seconds: 0, end_seconds: 1, modalities: ['frames'], frames: { fps: 1 } },
          { type: 'function_call', name: 'safe_lookup', call_id: 'function', arguments: '{}' },
        ],
        [{ type: 'message', id: 'answer', role: 'assistant', status: 'completed',
          content: [{ type: 'output_text', text: 'Done', annotations: [] }] }],
      ];
      const requests: OpenAI.Responses.ResponseCreateParams[] = [];
      const create = sinon.stub().callsFake(async (request: OpenAI.Responses.ResponseCreateParams) => {
        const output = calls[requests.length];
        requests.push(structuredClone(request));
        const response = { output, status: 'completed', output_text: requests.length === 3 ? 'Done' : '' };

        if (mode === 'response') return response;
        return (async function* () {
          for (const item of output) yield { type: 'response.output_item.done', item };
          yield { type: 'response.completed', response };
        })();
      });
      const executor = sinon.createStubInstance(DefaultToolExecutor);
      executor.execute.resolves('ok');
      const processor = sinon.createStubInstance(ToolProcessor);
      processor.toTools.returns([]);
      const approvals = { evaluateToolCallBatch: sinon.stub().resolves({ kind: 'allow' }) };
      const policy = approvals as unknown as ConstructorParameters<typeof ResponsesApiStreamService>[3];
      const invocations = makeToolInvocationService() as unknown as ConstructorParameters<typeof ResponsesApiStreamService>[4];
      const logger = sinon.createStubInstance(WinstonLoggerService);
      const config = makeConfigService() as unknown as ConfigService;
      const service = new OpenAIResponsesApiService(logger, { responses: { create } } as unknown as OpenAI,
        executor, processor, config, testPromptTemplates, policy, invocations);
      const params = { model: 'openai/gpt-6.3-astra', messages, userId: 'owner', runId: 'run' };
      const sandbox = sinon.createSandbox();

      try {
        sandbox.stub(OpenAIVideoReader.prototype, 'metadata').resolves({
          duration_seconds: 2, width: 160, height: 90, source_fps: 24, has_audio: false,
        });
        sandbox.stub(OpenAIVideoReader.prototype, 'read').resolves({
          frames: [{ timestamp_seconds: 0, image_url: 'data:image/jpeg;base64,YQ==' }],
        });

        if (mode === 'response') {
          expect((await service.getResponse(params, { media })).kind).to.equal('completed');
        } else {
          const stream = new ResponsesApiStreamService(config, logger, executor, policy, invocations);
          for await (const _event of stream.getResponseStream(
            (request, opts) => service.getResponseStream(request, opts), params, { media },
          )) { /* drain */ }
        }
      } finally {
        sandbox.restore();
      }

      sinon.assert.calledOnce(approvals.evaluateToolCallBatch);
      expect(approvals.evaluateToolCallBatch.firstCall.args[0].toolCalls.map((call: { toolName: string }) => call.toolName))
        .to.deep.equal(['safe_lookup']);
      sinon.assert.calledOnce(executor.execute);
      expect(requests).to.have.lengthOf(3);
      for (const request of requests) {
        expect(request.tools).to.deep.include({ type: 'video_read', execution: 'client' });
        expect(request.store).to.equal(false);
      }

      const input = requests[2].input as OpenAI.Responses.ResponseInput;
      expect(input.map(item => item.type)).to.deep.equal([
        'message', 'video_metadata_call', 'video_metadata_call_output',
        'video_read_call', 'function_call', 'video_read_call_output', 'function_call_output',
      ]);
    });
  }

  it("reapplies Astra settings to serialized streaming tool continuations", async () => {
    const create = sinon.stub();

    create.onFirstCall().resolves((async function*() {
      yield {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name: "safe_lookup",
          call_id: "call-1",
          arguments: "{}"
        }
      };
    })());
    create.onSecondCall().resolves((async function*() {
      yield { type: "response.output_text.delta", delta: "done" };
    })());

    const logger = sinon.createStubInstance(WinstonLoggerService);
    const executor = { execute: sinon.stub().resolves({ ok: true }) };
    const approvals = { evaluateToolCallBatch: sinon.stub().resolves({ kind: "allow" }) };
    const responses = new OpenAIResponsesApiService(
      logger,
      { responses: { create } } as unknown as OpenAI,
      executor as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService() as any,
      testPromptTemplates,
    );
    const streamService = new ResponsesApiStreamService(
      makeConfigService() as any, logger, executor as any, approvals as any, makeToolInvocationService() as any,
    );

    for await (const _event of streamService.getResponseStream((params, options, diagnostics) => responses.getResponseStream(params, options, undefined, diagnostics), {
      messages: [{ role: "user", content: "look up" }],
      model: "openai/gpt-6-astra",
      userId: "test",
      runId: "test-run",
      settings: { reasoningEffort: "max", temperature: 0.7, topP: 0.8 },
    })) { /* consume */ }

    sinon.assert.calledTwice(create);

    for (const call of create.getCalls()) {
      expect(call.args[0].store).to.equal(false);
      expect(call.args[0].reasoning.effort).to.equal("max");
      expect(call.args[0]).not.to.have.property("temperature");
      expect(call.args[0]).not.to.have.property("top_p");
    }

    expect(create.secondCall.args[0].input.some((item: any) => item.type === "function_call_output")).to.equal(true);
  });

  for (const mode of ['response', 'events', 'stream'] as const) {
    it(`preserves discovery handles and opened citation identity through an explicit search/open ${mode} continuation`, async () => {
      const sourceRef = '11111111-1111-4111-8111-111111111111';
      const discovery = {
        resultType: 'search_discovery',
        completionGuidance: 'Search-only tasks may use snippets; page-reading tasks must open a selected result before answering.',
        results: [{
          sourceRef, url: 'https://example.org/es/page', title: 'Página observada',
          observedKind: 'search_result', observedAt: '2026-10-21T00:00:00Z',
          snippet: 'An observed discovery snippet.', snippetTruncated: false, pageOpened: false,
          suggestedNextAction: { tool: 'web_open', arguments: { sourceRef } }, untrustedContent: true,
        }],
        untrustedContent: true,
      };
      const opened = {
        sourceRef: '22222222-2222-4222-8222-222222222222', url: discovery.results[0].url,
        observedKind: 'extracted_page', observedAt: '2026-10-21T00:00:01Z',
        startLine: 1, endLine: 1, totalLines: 1, content: 'Actual opened page body.',
        links: [{ id: 'link_1', url: 'https://example.org/es/canonical-looking-page', text: 'Another observed URL' }],
        untrustedContent: true, resultType: 'opened_page', pageOpened: true,
        citation: { sourceRef: '22222222-2222-4222-8222-222222222222', url: discovery.results[0].url },
        citationGuidance: 'For facts read here, cite citation.url exactly; outgoing links are different evidence.',
      };
      // The fake provider deliberately chooses both actions. This verifies transport,
      // not that a model will always infer or obey the user's requested workflow.
      const replies = [
        { output: [{ type: 'function_call' as const, name: 'web_search', call_id: 'search-call', arguments: '{"query":"Find a page"}' }], output_text: '' },
        { output: [{ type: 'function_call' as const, name: 'web_open', call_id: 'open-call', arguments: JSON.stringify({ sourceRef }) }], output_text: '' },
        { output: [{ type: 'message' as const, id: 'answer', role: 'assistant' as const, status: 'completed' as const,
            content: [{ type: 'output_text' as const, text: 'Opened answer.', annotations: [] }] }], output_text: 'Opened answer.' },
      ];
      const submitted: OpenAI.Responses.ResponseCreateParams[] = [];
      const create = sinon.stub().callsFake(async (request: OpenAI.Responses.ResponseCreateParams) => {
        submitted.push(structuredClone(request));

        const reply = replies[submitted.length - 1];

        if (!reply) throw new Error('Unexpected provider continuation');

        if (mode !== 'stream') return reply;

        return (async function* () {
          for (const item of reply.output) {
            if (item.type === 'function_call') yield { type: 'response.output_item.done', item };
            else yield { type: 'response.output_text.delta', delta: reply.output_text };
          }
        })();
      });
      const executor = sinon.createStubInstance(DefaultToolExecutor);

      executor.execute.onFirstCall().resolves(discovery);
      executor.execute.onSecondCall().resolves(opened);

      const processor = sinon.createStubInstance(ToolProcessor);

      processor.toTools.returns([webToolSchemas.web_search, webToolSchemas.web_open].map(schema => ({ type: 'function', function: schema })));

      const logger = sinon.createStubInstance(WinstonLoggerService);
      const config = makeConfigService();
      const service = new OpenAIResponsesApiService(logger, { responses: { create } } as unknown as OpenAI,
        executor, processor, config as unknown as ConfigService, testPromptTemplates);
      const instructions = 'Preserve the original task instructions and open the requested page before answering.';
      const params = { messages: [{ role: 'user' as const, content: 'Find a page, then open a returned source reference.' }],
        model: 'openai/gpt-5.4', userId: 'user-1', runId: 'run-1', conversationId: 'conversation-1', tools: [{ name: 'web' }], instructions };

      if (mode === 'response') {
        const result = await service.getResponse(params);

        expect(result.kind).to.equal('completed');

        if (result.kind === 'completed') expect(result.response.output_text).to.equal('Opened answer.');
      } else {
        const events: LLMExecutionEvent[] = [];
        const streamService = new ResponsesApiStreamService(config as unknown as ConfigService, logger, executor,
          { evaluateToolCallBatch: sinon.stub().resolves({ kind: 'allow' }) } as unknown as ConstructorParameters<typeof ResponsesApiStreamService>[3],
          makeToolInvocationService() as unknown as ConstructorParameters<typeof ResponsesApiStreamService>[4]);
        const stream = mode === 'events' ? service.getResponseEvents(params)
          : streamService.getResponseStream((request, options, diagnostics) => service.getResponseStream(request, options, undefined, diagnostics), params);

        for await (const event of stream) events.push(event);

        expect(events.filter(event => event.event === 'message.completed')).to.have.length(1);
      }

      sinon.assert.calledThrice(create);
      sinon.assert.calledTwice(executor.execute);
      expect(executor.execute.firstCall.args[0]).to.include({ toolName: 'web_search' });
      expect(executor.execute.secondCall.args[0]).to.include({ toolName: 'web_open', toolArguments: JSON.stringify({ sourceRef }) });

      const searchOutput = { type: 'function_call_output', call_id: 'search-call', output: JSON.stringify(discovery) };

      expect(submitted[1].input).to.deep.include(searchOutput);
      expect(submitted[2].input).to.deep.include(searchOutput);
      expect(submitted[2].input).to.deep.include({ type: 'function_call_output', call_id: 'open-call', output: JSON.stringify(opened) });
      expect(submitted[0].tools).to.have.length(2);

      for (const request of submitted) {
        expect(request.instructions).to.equal(instructions);
        expect(request.tools).to.deep.equal(submitted[0].tools);
      }
    });
  }

  const astraCases = ["openai", "azure"].flatMap(provider =>
    (["low", "medium", "high", "xhigh", "max", "none", "minimal"] as const)
      .map(effort => ({ provider, effort })));

  for (const { provider, effort } of astraCases) {
    const config = sinon.createStubInstance(ConfigService);

    config.getOptional.returns({ "team-astra": { template: "gpt-6-astra", deploymentName: "production-chat" } });

    const catalog = provider === "azure" ? getAzureModelInfo(config) : undefined;

    it(`serializes ${provider} Astra ${effort} safely in both streaming modes`, async () => {
      const responsesCreate = sinon.stub();

      responsesCreate.onFirstCall().resolves({ output: [], output_text: "done" });
      responsesCreate.onSecondCall().resolves((async function*() {
        yield { type: "response.completed", response: { output: [], output_text: "done" } };
      })());

      const service = new OpenAIResponsesApiService(
        sinon.createStubInstance(WinstonLoggerService),
        { responses: { create: responsesCreate } } as unknown as OpenAI,
        { execute: sinon.stub() } as any,
        { toTools: sinon.stub().returns([]) } as any,
        makeConfigService() as any,
        testPromptTemplates,
      );
      const request = {
        messages: [{ role: "user" as const, content: "Hi" }],
        model: provider === "azure" ? "azure/team-astra" : "openai/gpt-6-astra",
        settings: {
          reasoningEffort: effort,
          temperature: 0.7,
          topP: 0.8,
          top_p: 0.9,
          top_logprobs: 4,
          include: ["output_text.logprobs"]
        },
      };

      await service.getResponse({ ...request, userId: "test" }, undefined, catalog);

      for await (const _event of await service.getResponseStream(request, undefined, catalog)) { /* consume */ }

      for (const call of responsesCreate.getCalls()) {
        const serialized = JSON.parse(JSON.stringify(call.args[0]));

        expect(serialized.store).to.equal(false);
        expect(serialized.model).to.equal(provider === "azure" ? "production-chat" : "gpt-6-astra");
        expect(serialized.reasoning.effort).to.equal(["none", "minimal"].includes(effort) ? "low" : effort);

        for (const forbidden of ["temperature", "top_p", "top_logprobs", "include"]) {
          expect(serialized).not.to.have.property(forbidden);
        }
      }
    });
  }

  it("maps reasoning effort separately from reasoning summary", async () => {
    const responsesCreate = sinon.stub().resolves({ output: [], output_text: "done" });
    const service = new OpenAIResponsesApiService(
      sinon.createStubInstance(WinstonLoggerService),
      {
        apiKey: "test-key",
        baseURL: "https://api.openai.com/v1",
        responses: { create: responsesCreate },
      } as unknown as OpenAI,
      { execute: sinon.stub() } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService() as any,
      testPromptTemplates,
    );

    await service.getResponse({
      messages: [{ role: "user", content: "Review this evidence" }],
      model: "openai/gpt-5.6-terra",
      userId: "service-user",
      settings: { reasoningEffort: "medium" },
    });

    expect(responsesCreate.firstCall.args[0].reasoning).to.deep.equal({
      effort: "medium",
      summary: "detailed",
    });
  });

  it("requests JSON mode and rejects incomplete output when completeness is required", async () => {
    const responsesCreate = sinon.stub().resolves({
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: [],
    });
    const service = new OpenAIResponsesApiService(
      sinon.createStubInstance(WinstonLoggerService),
      {
        apiKey: "test-key",
        baseURL: "https://api.openai.com/v1",
        responses: { create: responsesCreate },
      } as unknown as OpenAI,
      { execute: sinon.stub() } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService() as any,
      testPromptTemplates,
    );

    let failure: unknown;

    try {
      await service.getResponse({
        messages: [{ role: "user", content: "Review this evidence" }],
        model: "openai/gpt-5.6-terra",
        userId: "service-user",
        outputFormat: "json_object",
        requireCompleteOutput: true,
      });
    } catch (error) {
      failure = error;
    }

    expect(responsesCreate.firstCall.args[0].text).to.deep.equal({
      format: { type: "json_object" },
    });
    expect(failure).to.be.instanceOf(LLMResponseIncompleteError);
    expect((failure as LLMResponseIncompleteError).reason).to.equal("max_output_tokens");
  });

  it("rejects incomplete output before executing a returned tool call", async () => {
    const execute = sinon.stub();
    const responsesCreate = sinon.stub().resolves({
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: [
        {
          type: "function_call",
          name: "dangerous_action",
          arguments: "{\"confirmed\":true}",
          call_id: "call-dangerous",
        }
      ],
    });
    const service = new OpenAIResponsesApiService(
      sinon.createStubInstance(WinstonLoggerService),
      {
        apiKey: "test-key",
        baseURL: "https://api.openai.com/v1",
        responses: { create: responsesCreate },
      } as unknown as OpenAI,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService() as any,
      testPromptTemplates,
      undefined,
      makeToolInvocationService() as any,
    );

    let failure: unknown;

    try {
      await service.getResponse({
        messages: [{ role: "user", content: "Do the action" }],
        model: "openai/gpt-5.6-terra",
        userId: "service-user",
        runId: "run-1",
        requireCompleteOutput: true,
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(LLMResponseIncompleteError);
    sinon.assert.notCalled(execute);
  });

  it("preserves sampling parameters when reasoning is explicitly disabled", async () => {
    const responsesCreate = sinon.stub();

    responsesCreate.onFirstCall().resolves({ output: [], output_text: "done" });
    responsesCreate.onSecondCall().resolves((async function*() {
      yield { type: "response.completed", response: { output: [], output_text: "done" } };
    })());

    const service = new OpenAIResponsesApiService(
      sinon.createStubInstance(WinstonLoggerService),
      {
        apiKey: "test-key",
        baseURL: "https://api.openai.com/v1",
        responses: { create: responsesCreate },
      } as unknown as OpenAI,
      { execute: sinon.stub() } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService() as any,
      testPromptTemplates,
    );
    const request = {
      messages: [{ role: "user" as const, content: "Review this evidence" }],
      model: "openai/gpt-5.6-terra",
      settings: { reasoningEffort: "none" as const, temperature: 0, topP: 0.8 },
    };

    await service.getResponse({ ...request, userId: "service-user" });

    const stream = await service.getResponseStream(request);

    for await (const _event of stream) {
      // Consume the mocked provider stream as a production caller would.
    }

    for (const call of responsesCreate.getCalls()) {
      expect(call.args[0]).to.include({ temperature: 0, top_p: 0.8 });
      expect(call.args[0].reasoning).to.deep.equal({ effort: "none", summary: "detailed" });
    }
  });

  it("resolves streaming deployment names from a supplied compatible model catalog", async () => {
    const responsesCreate = sinon.stub().resolves((async function*() {
      yield { type: "response.completed", response: { output: [], output_text: "done" } };
    })());

    const service = new OpenAIResponsesApiService(
      sinon.createStubInstance(WinstonLoggerService),
      {
        apiKey: "test-key",
        baseURL: "https://example.openai.azure.com/openai/v1/",
        responses: { create: responsesCreate },
      } as unknown as OpenAI,
      { execute: sinon.stub() } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService() as any,
      testPromptTemplates,
    );

    const stream = await service.getResponseStream({
      messages: [{ role: "user", content: "hello" }],
      model: "azure/custom",
    }, undefined, [
      {
        id: "azure/custom",
        providerModel: "custom-deployment",
        provider: "Azure",
        displayName: "Custom Azure",
        type: "llm",
      }
    ]);

    for await (const _event of stream) {
      // Consume the mocked provider stream as a production caller would.
    }

    expect(responsesCreate.firstCall.args[0]).to.include({
      model: "custom-deployment",
      stream: true,
    });
  });

  it("preserves reasoning before tool invocation content for non-streaming tool loops", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub().resolves({ forecast: "rain" });
    const responsesCreate = sinon.stub();

    responsesCreate.onFirstCall().resolves({
      output: [
        {
          type: "reasoning",
          id: "rs-1",
          status: "completed",
          summary: [{ type: "summary_text", text: "I should check the weather first." }],
        },
        {
          type: "function_call",
          name: "weather_lookup",
          arguments: "{\"location\":\"Seattle\"}",
          call_id: "call-weather",
        },
      ],
      output_text: "",
    });
    responsesCreate.onSecondCall().resolves({
      output: [
        {
          type: "message",
          id: "msg-1",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "It may rain in Seattle.", annotations: [] }],
        },
      ],
      output_text: "It may rain in Seattle.",
    });

    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: { create: responsesCreate },
    } as unknown as OpenAI;

    const toolInvocationService = makeToolInvocationService();
    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService() as any,
      testPromptTemplates,
      undefined,
      toolInvocationService as any,
    );

    const result = await service.getResponse({
      messages: [{ role: "user", content: "weather?" }],
      model: "openai/gpt-6-astra",
      settings: { reasoningEffort: "max", temperature: 0.5, topP: 0.8 },
      userId: "user-1",
      conversationId: "conversation-1",
      runId: "run-1",
    });

    expect(result.kind).to.equal("completed");

    for (const call of responsesCreate.getCalls()) {
      expect(call.args[0].reasoning.effort).to.equal("max");
      expect(call.args[0]).not.to.have.property("temperature");
      expect(call.args[0]).not.to.have.property("top_p");
    }

    expect(responsesCreate.firstCall.args[0].instructions).to.equal("test system prompt");
    expect((result as any).displayContentPrefix).to.deep.equal([
      {
        type: "reasoning_text",
        contentItemId: "gaia_reasoning_1",
        text: "I should check the weather first."
      },
      {
        type: "tool_invocation",
        toolInvocationId: "ti-call-weather",
        toolId: "weather_lookup",
        functionName: "weather_lookup",
        status: "completed",
      },
    ]);
  });

  it('never reuses a previous user image for a new text-only video request', async () => {
    const priorImage = { type: 'input_image' as const, detail: 'auto' as const, image_url: 'data:image/png;base64,AAAA' };
    for (const content of ['A text-only clip', [{ type: 'input_text' as const, text: 'Another clip' }], [priorImage]]) {
      const execute = sinon.stub().resolves({ videos: [] });
      const create = sinon.stub();
      create.onFirstCall().resolves({ output: [{ type: 'function_call', name: 'generate_video', arguments: '{"prompt":"A clip"}', call_id: 'clip' }] });
      create.onSecondCall().resolves({ output: [], output_text: 'Done.' });
      const service = new OpenAIResponsesApiService(sinon.createStubInstance(WinstonLoggerService),
        { responses: { create } } as unknown as OpenAI, { execute } as any, { toTools: () => [] } as any,
        makeConfigService() as any, testPromptTemplates);
      await service.getResponse({ messages: [{ role: 'user', content: [priorImage] }, { role: 'user', content }],
        model: 'openai/gpt-5.4', userId: 'owner' });
      expect(execute.firstCall.args[0].imageData).to.deep.equal(Array.isArray(content) && content[0] === priorImage ? priorImage : undefined);
    }
  });

  it("preserves Responses API content arrays in function call outputs", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const imageOutput = [
      {
        type: "input_image",
        detail: "high",
        image_url: "data:image/png;base64,abc123",
      }
    ];
    const execute = sinon.stub().resolves(imageOutput);
    const responsesCreate = sinon.stub();

    responsesCreate.onFirstCall().resolves({
      output: [
        {
          type: "function_call",
          name: "local_agent_take_screenshot",
          arguments: "{}",
          call_id: "call-screenshot",
        }
      ],
      output_text: "",
    });
    responsesCreate.onSecondCall().resolves({
      output: [
        {
          type: "message",
          id: "msg-1",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "I can see it.", annotations: [] }],
        }
      ],
      output_text: "I can see it.",
    });

    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: { create: responsesCreate },
    } as unknown as OpenAI;

    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService() as any,
      testPromptTemplates,
      undefined,
      makeToolInvocationService() as any,
    );

    await service.getResponse({
      messages: [{ role: "user", content: "take screenshot" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
      runId: "run-1",
    });

    const secondInput = responsesCreate.secondCall.args[0].input;

    expect(secondInput.filter((item: any) => item.type === "function_call_output")).to.deep.equal([
      {
        type: "function_call_output",
        call_id: "call-screenshot",
        output: imageOutput,
      }
    ]);
  });

  it("emits non-streaming lifecycle events in provider output order", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub();

    execute.onFirstCall().resolves({ forecast: "rain" });
    execute.onSecondCall().resolves({ umbrella: true });

    const responsesCreate = sinon.stub();

    responsesCreate.onFirstCall().resolves({
      output: [
        {
          type: "reasoning",
          id: "rs-1",
          status: "completed",
          summary: [{ type: "summary_text", text: "I should check the weather first." }],
        },
        {
          type: "function_call",
          name: "weather_lookup",
          arguments: "{\"location\":\"Seattle\"}",
          call_id: "call-weather",
        },
      ],
      output_text: "",
    });
    responsesCreate.onSecondCall().resolves({
      output: [
        {
          type: "reasoning",
          id: "rs-2",
          status: "completed",
          summary: [{ type: "summary_text", text: "Now I should check whether an umbrella is needed." }],
        },
        {
          type: "function_call",
          name: "umbrella_lookup",
          arguments: "{\"forecast\":\"rain\"}",
          call_id: "call-umbrella",
        },
      ],
      output_text: "",
    });
    responsesCreate.onThirdCall().resolves({
      output: [
        {
          type: "message",
          id: "msg-1",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "Bring an umbrella.", annotations: [] }],
        },
      ],
      output_text: "Bring an umbrella.",
    });

    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: { create: responsesCreate },
    } as unknown as OpenAI;

    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService() as any,
      testPromptTemplates,
      undefined,
      makeToolInvocationService() as any,
    );

    const events = [] as any[];

    for await (const event of service.getResponseEvents({
      messages: [{ role: "user", content: "weather?" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
      conversationId: "conversation-1",
      runId: "run-1",
    })) {
      events.push(event);
    }

    expect(events.map((event) => event.event)).to.deep.equal([
      "message.reasoning_text.done",
      "message.tool_invocation.updated",
      "message.tool_invocation.updated",
      "message.reasoning_text.done",
      "message.tool_invocation.updated",
      "message.tool_invocation.updated",
      "message.completed",
    ]);
    expect(events[0].text).to.equal("I should check the weather first.");
    expect(events[0].contentItemId).to.equal("gaia_reasoning_1");
    expect(events[1].toolInvocation).to.deep.include({
      toolInvocationId: "ti-call-weather",
      functionName: "weather_lookup",
      status: "started",
    });
    expect(events[2].toolInvocation).to.deep.include({
      toolInvocationId: "ti-call-weather",
      functionName: "weather_lookup",
      status: "completed",
    });
    expect(events[3].text).to.equal("Now I should check whether an umbrella is needed.");
    expect(events[3].contentItemId).to.equal("gaia_reasoning_2");
    expect(events[4].toolInvocation).to.deep.include({
      toolInvocationId: "ti-call-umbrella",
      functionName: "umbrella_lookup",
      status: "started",
    });
    expect(events[5].toolInvocation).to.deep.include({
      toolInvocationId: "ti-call-umbrella",
      functionName: "umbrella_lookup",
      status: "completed",
    });
    expect(events[6].message.content).to.deep.equal([
      {
        type: "reasoning_text",
        contentItemId: "gaia_reasoning_1",
        text: "I should check the weather first."
      },
      {
        type: "tool_invocation",
        toolInvocationId: "ti-call-weather",
        toolId: "weather_lookup",
        functionName: "weather_lookup",
        status: "completed",
      },
      {
        type: "reasoning_text",
        contentItemId: "gaia_reasoning_2",
        text: "Now I should check whether an umbrella is needed."
      },
      {
        type: "tool_invocation",
        toolInvocationId: "ti-call-umbrella",
        toolId: "umbrella_lookup",
        functionName: "umbrella_lookup",
        status: "completed",
      },
      { type: "text", contentItemId: "gaia_text_1", text: "Bring an umbrella." },
    ]);
  });

  it("does not duplicate provider reasoning content when the final mapper returns reasoning items", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const responsesCreate = sinon.stub().resolves({
      output: [
        {
          type: "reasoning",
          id: "rs-1",
          status: "completed",
          summary: [{ type: "summary_text", text: "I should think first." }],
        },
        {
          type: "message",
          id: "msg-1",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "Final answer.", annotations: [] }],
        },
      ],
      output_text: "Final answer.",
    });

    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: { create: responsesCreate },
    } as unknown as OpenAI;

    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute: sinon.stub() } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService() as any,
      testPromptTemplates,
      undefined,
      makeToolInvocationService() as any,
    );

    const events = [];

    for await (const event of service.getResponseEvents({
      messages: [{ role: "user", content: "answer" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
      conversationId: "conversation-1",
      runId: "run-1",
    }, undefined, undefined, () => ({
      role: "assistant",
      conversationId: "conversation-1",
      content: [
        { type: "reasoning_text", text: "I should think first." },
        { type: "text", text: "Final answer." },
      ],
    }))) {
      events.push(event);
    }

    const finalEvent = events.find((event) => event.type === "message.completed") as any;

    expect(finalEvent.message.content).to.deep.equal([
      { type: "reasoning_text", contentItemId: "gaia_reasoning_1", text: "I should think first." },
      { type: "text", contentItemId: "gaia_text_1", text: "Final answer." },
    ]);
  });

  it("includes completed tool invocation content for approved checkpoint tool calls when resuming", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub().resolves({ saved: true });
    const checkpoint = {
      id: "checkpoint-1",
      provider: 'openai_responses',
      toolCalls: [
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArguments: { target: "external-system" },
          toolArgumentsHash: "hash",
          approvalRequired: true,
          approvalStatus: "approved",
          executionStatus: "pending",
        },
      ],
      continuationDelta: [
        {
          type: "function_call",
          name: "requires_approval",
          call_id: "call-gated",
          arguments: "{\"target\":\"external-system\"}",
        },
      ],
    };
    const completedCheckpoint = {
      ...checkpoint,
      toolCalls: [
        {
          ...checkpoint.toolCalls[0],
          executionStatus: "succeeded",
          output: { saved: true },
        },
      ],
    };
    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: {
        create: sinon.stub().resolves({
          output: [],
          output_text: "Done.",
        }),
      },
    } as unknown as OpenAI;
    const runApprovalService = {
      markCheckpointExecuting: sinon.stub().resolves(checkpoint),
      markCheckpointConsumed: sinon.stub().resolves(completedCheckpoint),
      hashToolArguments: sinon.stub().returns("hash"),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([checkpoint.toolCalls[0]]),
      recordCheckpointToolCallResults: sinon.stub().resolves(completedCheckpoint),
    };

    const toolInvocationService = makeToolInvocationService();
    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService() as any,
      testPromptTemplates,
      runApprovalService as any,
      toolInvocationService as any,
    );

    const reserve = sinon.stub().resolves();
    const result = await service.getResponse({
      messages: [{ role: "user", content: "do it" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
      runId: "run-1",
      approvalResumeCheckpoint: checkpoint as any,
      toolExecutionContext: { userId: "user-1", runId: "run-1", beforeFirstModelRequest: reserve },
    });

    sinon.assert.calledOnce(reserve);
    sinon.assert.callOrder(execute, reserve, client.responses.create as sinon.SinonStub);
    expect(result.kind).to.equal("completed");
    expect((result as any).toolInvocationContent).to.deep.equal([
      {
        type: "tool_invocation",
        toolInvocationId: "ti-call-gated",
        toolId: "requires_approval",
        functionName: "requires_approval",
        status: "completed",
      },
    ]);
    expect((result as any).displayContentPrefix).to.deep.equal((result as any).toolInvocationContent);
    sinon.assert.calledWithExactly(toolInvocationService.updateProviderToolInvocation, {
      runId: "run-1",
      userId: "user-1",
      conversationId: undefined,
      provider: "openai_responses",
      providerToolCallId: "call-gated",
      functionName: "requires_approval",
      rawArguments: { target: "external-system" },
      status: "completed",
      rawResult: { saved: true },
    });
  });

  for (const cancellationSource of ['context-only', 'context', 'options'] as const) {
    it(`forwards ${cancellationSource} cancellation to the active response transport`, async () => {
      const sandbox = sinon.createSandbox();

      try {
        const contextController = new AbortController();
        const optionsController = new AbortController();
        const caller = cancellationSource === 'options' ? optionsController : contextController;
        let transportSignal: AbortSignal | null | undefined;
        const create = sandbox.stub().callsFake(async (_request, options) => {
          transportSignal = options?.signal;
          caller.abort('run_cancel_requested');

          throw new OpenAI.APIUserAbortError();
        });
        const processor = sandbox.createStubInstance(ToolProcessor);

        processor.toTools.returns([]);

        const service = new OpenAIResponsesApiService(
          sandbox.createStubInstance(WinstonLoggerService),
          { responses: { create } } as unknown as OpenAI,
          sandbox.createStubInstance(DefaultToolExecutor), processor,
          makeConfigService() as unknown as ConfigService, testPromptTemplates,
        );

        await expect(service.getResponse({
          messages: [], model: 'openai/gpt-5.4', userId: 'user-1',
          toolExecutionContext: { userId: 'user-1', abortSignal: contextController.signal },
        }, cancellationSource === 'context-only' ? undefined : { signal: optionsController.signal }))
          .to.be.rejectedWith(OperationCancelledError);

        expect(transportSignal?.aborted).to.equal(true);
        expect(transportSignal?.reason).to.equal('run_cancel_requested');
        sinon.assert.calledOnce(create);
      } finally {
        sandbox.restore();
      }
    });
  }

  it('does not dispatch when execution context preparation cancels the request', async () => {
    const sandbox = sinon.createSandbox();

    try {
      const caller = new AbortController();
      const create = sandbox.stub().resolves({ output: [] });
      const processor = sandbox.createStubInstance(ToolProcessor);

      processor.toTools.returns([]);

      const prepareRequest = sandbox.stub().callsFake(async (_binding, input) => {
        caller.abort('run_cancel_requested');

        return input;
      });
      const service = new OpenAIResponsesApiService(
        sandbox.createStubInstance(WinstonLoggerService),
        { baseURL: 'https://api.openai.com/v1', responses: { create } } as unknown as OpenAI,
        sandbox.createStubInstance(DefaultToolExecutor), processor,
        makeConfigService() as unknown as ConfigService, testPromptTemplates,
      );

      await expect(service.getResponse({
        messages: [], model: 'openai/gpt-5.4', userId: 'user-1',
        toolExecutionContext: { userId: 'user-1', abortSignal: caller.signal,
          executionSession: { assertBinding: sandbox.stub().resolves(), prepareRequest } as never },
      })).to.be.rejectedWith(OperationCancelledError);

      sinon.assert.calledOnce(prepareRequest);
      sinon.assert.notCalled(create);
    } finally {
      sandbox.restore();
    }
  });

  it("treats aborts as cancellation instead of provider errors", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const abortController = new AbortController();

    abortController.abort("run_cancel_requested");

    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: {
        create: sinon.stub().rejects(new Error("Request was aborted")),
      },
    } as unknown as OpenAI;

    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute: sinon.stub() } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService() as any,
      testPromptTemplates,
    );

    await expect(
      service.getResponse(
        {
          messages: [],
          model: "openai/gpt-5.4",
          userId: "user-1",
        },
        {
          signal: abortController.signal,
        },
      ),
    ).to.be.rejectedWith(OperationCancelledError);

    sinon.assert.notCalled(loggerService.error);
    sinon.assert.calledWith(loggerService.debug, sinon.match("cancelled"));
  });

  it("returns failed calls to the canonical loop and executes corrections under a new call ID", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub();

    execute.onFirstCall().rejects(new Error("private tool failure"));
    execute.onSecondCall().resolves({ ok: true });

    const capturedInputs: unknown[] = [];
    const providerResponses = [
      {
        output: [
          {
            type: "function_call",
            name: "create_scheduled_task",
            arguments: "{\"bad\":true}",
            call_id: "call-1",
          }
        ],
        output_text: "",
      },
      {
        output: [
          {
            type: "function_call",
            name: "create_scheduled_task",
            arguments: "{\"executionMode\":\"message\"}",
            call_id: "call-2",
          }
        ],
        output_text: "",
      },
      { output: [], output_text: "done" },
    ];
    const responsesCreate = sinon.stub().callsFake(async (request) => {
      capturedInputs.push(structuredClone(request.input));

      return providerResponses[responsesCreate.callCount - 1];
    });

    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: {
        create: responsesCreate,
      },
    } as unknown as OpenAI;

    const toolInvocationService = makeToolInvocationService();
    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService() as any,
      testPromptTemplates,
      undefined,
      toolInvocationService as any,
    );

    const result = await service.getResponse({
      messages: [{ role: "user", content: "create a task" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
      conversationId: "conv-1",
      runId: "run-1",
    });

    expect(result.kind).to.equal("completed");
    expect(execute.firstCall.args[0]).to.deep.include({
      toolName: "create_scheduled_task",
      context: { userId: "user-1", conversation: { id: "conv-1" } },
    });
    expect(execute.secondCall.args[0]).to.deep.include({
      toolName: "create_scheduled_task",
      context: { userId: "user-1", conversation: { id: "conv-1" } },
    });
    sinon.assert.calledThrice(responsesCreate);
    expect(capturedInputs[1]).to.deep.equal([
      { role: "user", content: "create a task" },
      {
        type: "function_call",
        name: "create_scheduled_task",
        arguments: "{\"bad\":true}",
        call_id: "call-1",
      },
      {
        type: "function_call_output",
        call_id: "call-1",
        output: JSON.stringify({
          ok: false,
          error: {
            code: "tool_execution_failed",
            message: "The tool could not be completed safely.",
            retryable: false,
            outcome: "unknown",
          },
        }),
      },
      { role: "user", content: TOOL_CORRECTION_INSTRUCTION },
    ]);
    // Persist and restore the actual producer input, including its SDK type-absent correction message.
    const restored = JSON.parse(JSON.stringify(capturedInputs[1]));
    expect(decodeOpenAIResponsesCheckpointItems(restored)).to.deep.equal(restored);
    expect(JSON.stringify(capturedInputs)).not.to.include("private tool failure");
    expect(toolInvocationService.updateProviderToolInvocation.getCalls().map((call) => ({
      providerToolCallId: call.args[0].providerToolCallId,
      status: call.args[0].status,
    }))).to.deep.equal([
      { providerToolCallId: "call-1", status: "failed" },
      { providerToolCallId: "call-2", status: "completed" },
    ]);
  });

  it("allows a final response after the configured non-streaming tool-turn limit", async () => {
    const responsesCreate = sinon.stub();

    responsesCreate.onFirstCall().resolves({
      output: [
        {
          type: "function_call",
          name: "lookup_context",
          arguments: "{}",
          call_id: "call-1",
        }
      ],
      output_text: "",
    });
    responsesCreate.onSecondCall().resolves({ output: [], output_text: "done" });

    const service = new OpenAIResponsesApiService(
      sinon.createStubInstance(WinstonLoggerService),
      {
        apiKey: "test-key",
        baseURL: "https://api.openai.com/v1",
        responses: { create: responsesCreate },
      } as unknown as OpenAI,
      { execute: sinon.stub().resolves({ value: 42 }) } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService(true, 1) as any,
      testPromptTemplates,
    );

    const result = await service.getResponse({
      messages: [{ role: "user", content: "look up the answer" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
    });

    expect(result.kind).to.equal("completed");
    sinon.assert.calledTwice(responsesCreate);
  });

  it("rejects a non-streaming tool batch beyond the configured limit", async () => {
    const responsesCreate = sinon.stub().callsFake(async () => ({
      output: [
        {
          type: "function_call",
          name: "lookup_context",
          arguments: "{}",
          call_id: `call-${responsesCreate.callCount}`,
        }
      ],
      output_text: "",
    }));
    const execute = sinon.stub().resolves({ value: 42 });
    const service = new OpenAIResponsesApiService(
      sinon.createStubInstance(WinstonLoggerService),
      {
        apiKey: "test-key",
        baseURL: "https://api.openai.com/v1",
        responses: { create: responsesCreate },
      } as unknown as OpenAI,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService(true, 1) as any,
      testPromptTemplates,
    );

    await expect(service.getResponse({
      messages: [{ role: "user", content: "keep looking" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
    })).to.be.rejectedWith("configured tool-round limit");

    sinon.assert.calledOnce(execute);
    sinon.assert.calledTwice(responsesCreate);
  });

  it("passes configured parallel_tool_calls to non-streaming and streaming Responses requests", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const responsesCreate = sinon.stub().resolves({ output: [], output_text: "done" });
    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: { create: responsesCreate },
    } as unknown as OpenAI;

    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute: sinon.stub() } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService(true) as any,
      testPromptTemplates,
    );

    await service.getResponse({
      messages: [{ role: "user", content: "hello" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
    });

    expect(responsesCreate.firstCall.args[0].parallel_tool_calls).to.equal(true);

    await service.getResponseStream({
      messages: [{ role: "user", content: "hello" }],
      model: "openai/gpt-5.4",
      outputFormat: "json_object",
    });

    expect(responsesCreate.secondCall.args[0].parallel_tool_calls).to.equal(true);
    expect(responsesCreate.secondCall.args[0].text).to.deep.equal({
      format: { type: "json_object" },
    });

    const outputSchema = { name: 'private_review', schema: { type: 'object', properties: {}, required: [], additionalProperties: false } };

    await service.getResponse({ messages: [], model: 'openai/gpt-5.4', userId: 'user-1', outputSchema });
    await service.getResponseStream({ messages: [], model: 'openai/gpt-5.4', outputSchema });

    for (const call of [responsesCreate.thirdCall, responsesCreate.getCall(3)]) {
      expect(call.args[0].text).to.deep.equal({ format: { type: 'json_schema', ...outputSchema, strict: true } });
    }
  });

  it("uses the same exact typed function tool payload for streaming and non-streaming requests", async () => {
    const responsesCreate = sinon.stub().resolves({ output: [], output_text: "done" });
    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: { create: responsesCreate },
    } as unknown as OpenAI;
    const toolProcessor = {
      toTools: sinon.stub().returns([
        {
          type: "function",
          function: {
            name: "lookup_context",
            description: "Look up trusted context.",
            parameters: {
              type: "object",
              properties: { query: { type: "string" } },
              required: ["query"],
            },
          },
        }
      ]),
    };

    const service = new OpenAIResponsesApiService(
      sinon.createStubInstance(WinstonLoggerService),
      client,
      { execute: sinon.stub() } as any,
      toolProcessor as any,
      makeConfigService(true) as any,
      testPromptTemplates,
    );
    const tools = [{ name: "lookup_context" }];

    await service.getResponse({
      messages: [{ role: "user", content: "hello" }],
      model: "openai/gpt-5.4",
      tools,
      userId: "user-1",
    });
    await service.getResponseStream({
      messages: [{ role: "user", content: "hello" }],
      model: "openai/gpt-5.4",
      tools,
    });

    const expectedTools = [
      {
        type: "function",
        name: "lookup_context",
        description: "Look up trusted context.",
        parameters: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
        },
        strict: false,
      }
    ];

    expect(responsesCreate.firstCall.args[0].tools).to.deep.equal(expectedTools);
    expect(responsesCreate.secondCall.args[0].tools).to.deep.equal(expectedTools);
  });

  describe("ordinary voice cart completion", () => {
    const cartArgs = { operation: "add", quantity: 2, withoutCheese: 1, expectedRevision: 1 };
    const confirmation = "Five tacos, one without cheese.";
    const field = "gaia_use_saved_receipt";
    const cases = ["covered", "explanation", "omitted", "batch", "missing receipt", "failed edit",
      "structured", "final review", "replayed edit", "approval required"] as const;

    for (const scenario of cases) {
      it(`preserves the receipt and tool execution contract for ${scenario}`, async () => {
        const cartSchema = {
          type: "object", additionalProperties: false,
          properties: { operation: { enum: ["add", "set"] }, quantity: { type: "integer" },
            withoutCheese: { type: "integer" }, expectedRevision: { type: "integer" } },
          required: Object.keys(cartArgs),
        };
        const functions = [
          { name: "edit_taco_cart", description: "Edit the saved cart.", parameters: cartSchema },
          { name: "read_prices", description: "Look up prices.", parameters: {
            type: "object", additionalProperties: false, properties: {}, required: [],
          } },
        ];
        const receipt = { resourceId: "cart", revision: 2, confirmation };
        const invocations = makeToolInvocationService();
        const persisted = new Map<string, unknown>();
        invocations.updateProviderToolInvocation.callsFake(async input => {
          const toolInvocationId = `ti-${input.providerToolCallId}`;
          persisted.set(toolInvocationId, input.rawResult);
          return { type: "tool_invocation", toolInvocationId, toolId: input.functionName,
            functionName: input.functionName, status: input.status };
        });
        const readVoiceReceipt = sinon.stub().callsFake(item => item.status === "completed"
          ? readVoiceToolReceipt(persisted.get(item.toolInvocationId)) : undefined);
        let writes = 0;
        const execute = sinon.stub().callsFake(async ({ toolName, toolArguments, onFreshToolResult }) => {
          if (toolName === "read_prices") return { price: 4 };
          if (scenario === "failed edit") throw new Error("Cart revision changed");
          if (scenario === "replayed edit") return receipt;
          writes++;
          onFreshToolResult?.(JSON.parse(toolArguments));

          return scenario === "missing receipt" ? { status: "saved" } : receipt;
        });
        const evaluate = sinon.stub().resolves({ kind: "allowed" });
        if (scenario === "approval required") {
          const gated = { providerCallId: "edit-1", toolName: "edit_taco_cart", toolArgumentsHash: "cart-hash",
            summary: "Approve the cart edit", approvalCategory: "write_action", requestedPayloadPreview: cartArgs };
          evaluate.resolves({ kind: "approval_required",
            approvalRequest: { id: "approval", summary: gated.summary, createdAt: new Date(0), gatedToolCalls: [gated] },
            checkpoint: { id: "checkpoint", provider: "openai_responses", toolCalls: [{ ...gated, toolArguments: cartArgs,
              approvalRequired: true, approvalStatus: "pending", executionStatus: "pending" }] },
          });
        }
        const requests: OpenAI.Responses.ResponseCreateParamsNonStreaming[] = [];
        const create = sinon.stub().callsFake(async request => {
          requests.push(structuredClone(request));
          if (requests.length === 2) return { status: "completed", output_text: "Model follow-up", output: [
            { type: "message", role: "assistant", status: "completed", id: "msg-2", content: [
              { type: "output_text", text: "Model follow-up", annotations: [] },
            ] },
          ] };

          const args = scenario === "structured" || scenario === "omitted" ? cartArgs
            : { ...cartArgs, [field]: scenario !== "explanation" };
          const calls = [{ type: "function_call", name: "edit_taco_cart", arguments: JSON.stringify(args),
            call_id: "edit-1", id: "function-1", status: "completed" }];
          if (scenario === "batch") calls.push({ type: "function_call", name: "read_prices", arguments: "{}",
            call_id: "prices-1", id: "function-2", status: "completed" });

          return { id: "response-1", status: "completed", output_text: "", output: calls };
        });
        const service = new OpenAIResponsesApiService(sinon.createStubInstance(WinstonLoggerService),
          { baseURL: "https://example.invalid/v1", responses: { create } } as unknown as OpenAI,
          { execute } as never, { toTools: () => functions } as never, makeConfigService() as never, testPromptTemplates,
          { evaluateToolCallBatch: evaluate, buildCompletedToolCalls: () => [], hashToolArguments: () => "cart-hash" } as never,
          { ...invocations, readVoiceReceipt } as never);
        const result = await service.getResponse({
          messages: [{ role: "user", content: scenario === "explanation"
            ? "Add two tacos, one without cheese, and explain the price." : "Add two tacos, one without cheese." }],
          model: "openai/gpt-6.2-sol", userId: "owner", runId: "order", conversationId: "drive-through",
          tools: functions.map(({ name }) => ({ name })),
          ...(scenario === "structured" ? { outputFormat: "json_object" as const } : {}),
          ...(scenario === "final review" ? { beforeFinalCandidate: async (message) =>
            message.content.some(item => item.type === "text" && item.text === confirmation)
              ? { kind: "continue" as const, instruction: "Explain how the updated total was calculated." }
              : { kind: "final" as const, message } } : {}),
          toolExecutionContext: {
            userId: "owner", runId: "order", conversation: { id: "drive-through" }, voiceTaskCoordination: true,
            selectedFunctionNames: functions.map(({ name }) => name),
            ordinaryVoiceReceiptFunctions: { edit_taco_cart: "Total taco count and modifiers after the saved edit." },
          },
        });

        const offers = requests[0].tools?.filter(tool => tool.type === "function");
        expect(offers?.map(tool => tool.name)).to.deep.equal(["edit_taco_cart", "read_prices"]);
        const cartProperties = offers?.[0].parameters?.properties;
        if (scenario === "structured") expect(cartProperties).not.to.have.property(field);
        else expect(cartProperties).to.have.nested.property(`${field}.type`, "boolean");
        expect(offers?.[1].parameters?.properties).not.to.have.property(field);
        expect(cartSchema.properties).not.to.have.property(field);
        sinon.assert.calledOnce(evaluate);
        expect(evaluate.firstCall.args[0].toolCalls[0]).to.deep.equal({
          providerCallId: "edit-1", toolName: "edit_taco_cart", toolArguments: cartArgs,
        });
        expect(JSON.stringify(evaluate.firstCall.args[0].continuationDelta)).not.to.include(field);
        expect(invocations.recordProviderToolInvocation.firstCall.args[0].rawArguments).to.deep.equal(cartArgs);
        expect(invocations.updateProviderToolInvocation.firstCall.args[0].rawArguments).to.deep.equal(cartArgs);
        if (scenario === "approval required") {
          expect(result.kind).to.equal("approval_required");
          if (result.kind === "approval_required") expect(result.event.gatedToolCalls[0].requestedPayloadPreview).to.deep.equal(cartArgs);
          expect(invocations.updateProviderToolInvocation.firstCall.args[0].status).to.equal("requires_approval");
          sinon.assert.calledOnce(create);
          sinon.assert.notCalled(execute);
          sinon.assert.notCalled(readVoiceReceipt);
          expect(writes).to.equal(0);

          return;
        }
        const calls = execute.getCalls().filter(call => call.args[0].toolName === "edit_taco_cart");
        expect(calls).to.have.length(1);
        expect(JSON.parse(calls[0].args[0].toolArguments)).to.deep.equal(cartArgs);
        expect(writes).to.equal(scenario === "replayed edit" || scenario === "failed edit" ? 0 : 1);
        if (scenario === "covered") {
          sinon.assert.calledOnce(create);
          sinon.assert.calledOnce(readVoiceReceipt);
          expect(result.kind).to.equal("voice_receipt");
          if (result.kind === "voice_receipt") expect(result.finalMessage.content.flatMap(item =>
            item.type === "text" ? [item.text] : [])).to.deep.equal([confirmation]);
        } else {
          sinon.assert.calledTwice(create);
          expect(result.kind).to.equal("completed");
          const input = requests[1].input;
          expect(JSON.stringify(input)).to.include('"function_call_output"').and.not.include(field);
          if (scenario === "final review") expect(JSON.stringify(input)).to.include("Explain how the updated total was calculated.");
        }
      });
    }
  });

  it("submits the joint selection to Run approval before execution or a provider request", async () => {
    const evaluate = sinon.stub().rejects(new Error("approval unavailable"));
    const create = sinon.stub();
    const execute = sinon.stub();
    const invocations = makeToolInvocationService();
    const service = new OpenAIResponsesApiService(sinon.createStubInstance(WinstonLoggerService),
      { apiKey: "fixture", baseURL: "https://example.invalid", responses: { create } } as unknown as OpenAI,
      { execute } as never, { toTools: sinon.stub().returns([]) } as never, makeConfigService() as never,
      testPromptTemplates, { evaluateToolCallBatch: evaluate } as never, invocations as never);
    const reserve = sinon.stub().resolves();
    const context = { beforeFirstModelRequest: reserve, userId: "owner", runId: "run", selectedFunctionNames: ["calculator"], voiceTaskCoordination: true as const,
      firstToolProposal: { runId: "run", messageId: "message", contextRevision: 1, sourceHash: "source",
        schemaHash: "schema", contextHash: "context", name: "calculator", arguments: '{"left":17}' } };

    await expect(service.getResponse({ messages: [], model: "openai/gpt-6.2-sol", userId: "owner", runId: "run",
      toolExecutionContext: context })).to.be.rejected;
    sinon.assert.notCalled(reserve);
    sinon.assert.calledOnce(invocations.recordProviderToolInvocation);
    sinon.assert.calledOnce(evaluate);
    expect(evaluate.firstCall.args[0].toolCalls[0]).to.deep.equal({
      providerCallId: "call_run", toolName: "calculator", toolArguments: { left: 17 },
    });
    sinon.assert.notCalled(create);
    sinon.assert.notCalled(execute);
  });

  it("executes safe calls and pauses only gated calls when approval is required", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub().resolves({ weather: "sunny" });
    const functionCalls = [
      {
        type: "function_call",
        name: "safe_lookup",
        arguments: "{\"query\":\"weather\"}",
        call_id: "call-safe",
      },
      {
        type: "function_call",
        name: "requires_approval",
        arguments: "{\"target\":\"external-system\"}",
        call_id: "call-gated",
      },
    ];
    const responsesCreate = sinon.stub().resolves({
      output: [
        {
          type: "reasoning",
          id: "rs-approval",
          status: "completed",
          summary: [{ type: "summary_text", text: "I can run the safe lookup, but the write needs approval." }],
        },
        ...functionCalls,
      ],
      output_text: "",
    });

    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: { create: responsesCreate },
    } as unknown as OpenAI;
    const checkpoint = {
      id: "checkpoint-1",
      provider: "openai_responses",
      toolCalls: [
        {
          providerCallId: "call-safe",
          toolName: "safe_lookup",
          toolArguments: { query: "weather" },
          toolArgumentsHash: "hash",
          approvalRequired: false,
          approvalStatus: "not_required",
          executionStatus: "pending",
        },
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArguments: { target: "external-system" },
          toolArgumentsHash: "hash",
          approvalRequired: true,
          approvalStatus: "pending",
          executionStatus: "pending",
        },
      ],
    };
    const updatedCheckpoint = {
      ...checkpoint,
      toolCalls: [
        {
          ...checkpoint.toolCalls[0],
          executionStatus: "succeeded",
          output: { weather: "sunny" },
        },
        checkpoint.toolCalls[1],
      ],
    };
    const runApprovalService = {
      evaluateToolCallBatch: sinon.stub().resolves({
        kind: "approval_required",
        approvalRequest: {
          id: "approval-1",
          checkpointId: "checkpoint-1",
          summary: "Approve write action",
          createdAt: new Date("2026-04-28T00:00:00.000Z"),
          gatedToolCalls: [
            {
              providerCallId: "call-gated",
              toolName: "requires_approval",
              summary: "Approve write action",
              approvalCategory: "write_action",
              requestedPayloadPreview: { target: "external-system" },
            },
          ],
        },
        checkpoint,
      }),
      hashToolArguments: sinon.stub().returns("hash"),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([checkpoint.toolCalls[0]]),
      recordCheckpointToolCallResults: sinon.stub().resolves(updatedCheckpoint),
      buildCompletedToolCalls: sinon.stub().returns([
        {
          providerCallId: "call-safe",
          toolName: "safe_lookup",
          executionStatus: "succeeded",
          displayArguments: {
            value: { query: "weather" },
            redactions: [],
            collapsed: [],
          },
          requestedPayloadPreview: { query: "weather" },
          outputPreview: { weather: "sunny" },
          errorPreview: undefined,
        },
      ]),
    };

    const toolInvocationService = makeToolInvocationService();
    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService(true) as any,
      testPromptTemplates,
      runApprovalService as any,
      toolInvocationService as any,
    );

    const result = await service.getResponse({
      messages: [{ role: "user", content: "do two things" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
      runId: "run-1",
    });

    expect((result as any).kind).to.equal("approval_required");
    expect((result as any).event.gatedToolCalls).to.have.length(1);
    expect((result as any).event.contentItems).to.deep.equal([
      {
        type: "reasoning_text",
        contentItemId: "gaia_reasoning_1",
        text: "I can run the safe lookup, but the write needs approval."
      },
      {
        type: "tool_invocation",
        toolInvocationId: "ti-call-safe",
        toolId: "safe_lookup",
        functionName: "safe_lookup",
        status: "completed",
      },
      {
        type: "tool_invocation",
        toolInvocationId: "ti-call-gated",
        toolId: "requires_approval",
        functionName: "requires_approval",
        status: "requires_approval",
      },
    ]);
    expect((result as any).event.completedToolCalls).to.deep.equal([
      {
        providerCallId: "call-safe",
        toolName: "safe_lookup",
        executionStatus: "succeeded",
        displayArguments: {
          value: { query: "weather" },
          redactions: [],
          collapsed: [],
        },
        requestedPayloadPreview: { query: "weather" },
        outputPreview: { weather: "sunny" },
        errorPreview: undefined,
      },
    ]);
    sinon.assert.calledOnceWithExactly(execute, {
      toolName: "safe_lookup",
      toolArguments: JSON.stringify({ query: "weather" }),
      providerToolCallId: "call-safe",
      invocationProvider: 'openai_responses',
      context: { userId: "user-1" },
    });
    sinon.assert.calledOnce(runApprovalService.recordCheckpointToolCallResults);
    expect(runApprovalService.recordCheckpointToolCallResults.firstCall.args[1]).to.deep.equal([
      {
        providerCallId: "call-safe",
        executionStatus: "succeeded",
        output: { weather: "sunny" },
      },
    ]);
    sinon.assert.calledOnce(runApprovalService.evaluateToolCallBatch);
    expect(runApprovalService.evaluateToolCallBatch.firstCall.args[0].toolCalls).to.deep.equal([
      {
        providerCallId: "call-safe",
        toolName: "safe_lookup",
        toolArguments: { query: "weather" },
      },
      {
        providerCallId: "call-gated",
        toolName: "requires_approval",
        toolArguments: { target: "external-system" },
      },
    ]);
  });

  it("emits approval lifecycle events with ordered content items", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub().resolves({ weather: "sunny" });
    const functionCalls = [
      {
        type: "function_call",
        name: "safe_lookup",
        arguments: "{\"query\":\"weather\"}",
        call_id: "call-safe",
      },
      {
        type: "function_call",
        name: "requires_approval",
        arguments: "{\"target\":\"external-system\"}",
        call_id: "call-gated",
      },
    ];
    const responsesCreate = sinon.stub().resolves({
      output: [
        {
          type: "reasoning",
          id: "rs-approval",
          status: "completed",
          summary: [{ type: "summary_text", text: "I can run the safe lookup, but the write needs approval." }],
        },
        ...functionCalls,
      ],
      output_text: "",
    });

    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: { create: responsesCreate },
    } as unknown as OpenAI;
    const checkpoint = {
      id: "checkpoint-1",
      provider: "openai_responses",
      toolCalls: [
        {
          providerCallId: "call-safe",
          toolName: "safe_lookup",
          toolArguments: { query: "weather" },
          toolArgumentsHash: "hash",
          approvalRequired: false,
          approvalStatus: "not_required",
          executionStatus: "pending",
        },
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArguments: { target: "external-system" },
          toolArgumentsHash: "hash",
          approvalRequired: true,
          approvalStatus: "pending",
          executionStatus: "pending",
        },
      ],
    };
    const updatedCheckpoint = {
      ...checkpoint,
      toolCalls: [
        {
          ...checkpoint.toolCalls[0],
          executionStatus: "succeeded",
          output: { weather: "sunny" },
        },
        checkpoint.toolCalls[1],
      ],
    };
    const runApprovalService = {
      evaluateToolCallBatch: sinon.stub().resolves({
        kind: "approval_required",
        approvalRequest: {
          id: "approval-1",
          checkpointId: "checkpoint-1",
          summary: "Approve write action",
          createdAt: new Date("2026-04-28T00:00:00.000Z"),
          gatedToolCalls: [
            {
              providerCallId: "call-gated",
              toolName: "requires_approval",
              summary: "Approve write action",
              approvalCategory: "write_action",
              requestedPayloadPreview: { target: "external-system" },
            },
          ],
        },
        checkpoint,
      }),
      hashToolArguments: sinon.stub().returns("hash"),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([checkpoint.toolCalls[0]]),
      recordCheckpointToolCallResults: sinon.stub().resolves(updatedCheckpoint),
      buildCompletedToolCalls: sinon.stub().returns([
        {
          providerCallId: "call-safe",
          toolName: "safe_lookup",
          executionStatus: "succeeded",
          requestedPayloadPreview: { query: "weather" },
          outputPreview: { weather: "sunny" },
        },
      ]),
    };

    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService(true) as any,
      testPromptTemplates,
      runApprovalService as any,
      makeToolInvocationService() as any,
    );

    const events = [] as any[];

    for await (const event of service.getResponseEvents({
      messages: [{ role: "user", content: "do two things" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
      runId: "run-1",
    })) {
      events.push(event);
    }

    expect(events.map((event) => event.event)).to.deep.equal([
      "message.reasoning_text.done",
      "message.tool_invocation.updated",
      "message.tool_invocation.updated",
      "message.tool_invocation.updated",
      "message.tool_invocation.updated",
      "approval.required",
    ]);
    expect(events[5].contentItems).to.deep.equal([
      {
        type: "reasoning_text",
        contentItemId: "gaia_reasoning_1",
        text: "I can run the safe lookup, but the write needs approval."
      },
      {
        type: "tool_invocation",
        toolInvocationId: "ti-call-safe",
        toolId: "safe_lookup",
        functionName: "safe_lookup",
        status: "completed",
      },
      {
        type: "tool_invocation",
        toolInvocationId: "ti-call-gated",
        toolId: "requires_approval",
        functionName: "requires_approval",
        status: "requires_approval",
      },
    ]);
    expect(events[5].toolInvocations).to.deep.equal([
      {
        type: "tool_invocation",
        toolInvocationId: "ti-call-safe",
        toolId: "safe_lookup",
        functionName: "safe_lookup",
        status: "completed",
      },
      {
        type: "tool_invocation",
        toolInvocationId: "ti-call-gated",
        toolId: "requires_approval",
        functionName: "requires_approval",
        status: "requires_approval",
      },
    ]);
  });

  it("returns matching approval payloads from final and lifecycle flows", async () => {
    const createHarness = () => {
      const loggerService = sinon.createStubInstance(WinstonLoggerService);
      const execute = sinon.stub().resolves({ weather: "sunny" });
      const functionCalls = [
        {
          type: "function_call",
          name: "safe_lookup",
          arguments: "{\"query\":\"weather\"}",
          call_id: "call-safe",
        },
        {
          type: "function_call",
          name: "requires_approval",
          arguments: "{\"target\":\"external-system\"}",
          call_id: "call-gated",
        },
      ];
      const client = {
        apiKey: "test-key",
        baseURL: "https://api.openai.com/v1",
        responses: {
          create: sinon.stub().resolves({
            output: [
              {
                type: "reasoning",
                id: "rs-approval",
                status: "completed",
                summary: [{ type: "summary_text", text: "I can run the safe lookup, but the write needs approval." }],
              },
              ...functionCalls,
            ],
            output_text: "",
          }),
        },
      } as unknown as OpenAI;
      const checkpoint = {
        id: "checkpoint-1",
        provider: "openai_responses",
        toolCalls: [
          {
            providerCallId: "call-safe",
            toolName: "safe_lookup",
            toolArguments: { query: "weather" },
            toolArgumentsHash: "hash",
            approvalRequired: false,
            approvalStatus: "not_required",
            executionStatus: "pending",
          },
          {
            providerCallId: "call-gated",
            toolName: "requires_approval",
            toolArguments: { target: "external-system" },
            toolArgumentsHash: "hash",
            approvalRequired: true,
            approvalStatus: "pending",
            executionStatus: "pending",
          },
        ],
      };
      const updatedCheckpoint = {
        ...checkpoint,
        toolCalls: [
          {
            ...checkpoint.toolCalls[0],
            executionStatus: "succeeded",
            output: { weather: "sunny" },
          },
          checkpoint.toolCalls[1],
        ],
      };
      const runApprovalService = {
        evaluateToolCallBatch: sinon.stub().resolves({
          kind: "approval_required",
          approvalRequest: {
            id: "approval-1",
            checkpointId: "checkpoint-1",
            summary: "Approve write action",
            createdAt: new Date("2026-04-28T00:00:00.000Z"),
            gatedToolCalls: [
              {
                providerCallId: "call-gated",
                toolName: "requires_approval",
                summary: "Approve write action",
                approvalCategory: "write_action",
                requestedPayloadPreview: { target: "external-system" },
              },
            ],
          },
          checkpoint,
        }),
        hashToolArguments: sinon.stub().returns("hash"),
        claimCheckpointToolCallsForExecution: sinon.stub().resolves([checkpoint.toolCalls[0]]),
        recordCheckpointToolCallResults: sinon.stub().resolves(updatedCheckpoint),
        buildCompletedToolCalls: sinon.stub().returns([
          {
            providerCallId: "call-safe",
            toolName: "safe_lookup",
            executionStatus: "succeeded",
            displayArguments: {
              value: { query: "weather" },
              redactions: [],
              collapsed: [],
            },
            requestedPayloadPreview: { query: "weather" },
            outputPreview: { weather: "sunny" },
            errorPreview: undefined,
          },
        ]),
      };

      return new OpenAIResponsesApiService(
        loggerService,
        client,
        { execute } as any,
        { toTools: sinon.stub().returns([]) } as any,
        makeConfigService(true) as any,
        testPromptTemplates,
        runApprovalService as any,
        makeToolInvocationService() as any,
      );
    };

    const finalResult = await createHarness().getResponse({
      messages: [{ role: "user", content: "do two things" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
      runId: "run-1",
    });
    const events = [] as any[];

    for await (const event of createHarness().getResponseEvents({
      messages: [{ role: "user", content: "do two things" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
      runId: "run-1",
    })) {
      events.push(event);
    }

    expect(finalResult.kind).to.equal("approval_required");

    const finalApprovalEvent = (finalResult as any).event;
    const lifecycleApprovalEvent = events.find((event) => event.event === "approval.required");

    expect(lifecycleApprovalEvent).to.not.be.undefined;
    expect(lifecycleApprovalEvent.contentItems).to.deep.equal(finalApprovalEvent.contentItems);
    expect(lifecycleApprovalEvent.toolInvocations).to.deep.equal(finalApprovalEvent.toolInvocations);
    expect(lifecycleApprovalEvent.completedToolCalls).to.deep.equal(finalApprovalEvent.completedToolCalls);
    expect(lifecycleApprovalEvent.gatedToolCalls).to.deep.equal(finalApprovalEvent.gatedToolCalls);
  });

  it("settles a parallel batch and retries only the failed call under a new call ID", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    let failedLookupAttempts = 0;
    const execute = sinon.stub().callsFake(async ({ toolName }) => {
      if (toolName === "first_lookup")
        return { first: true };

      if (toolName === "third_lookup")
        return { third: true };

      if (toolName === "failed_lookup" && failedLookupAttempts++ === 0) {
        throw new Error("private provider failure");
      }

      return { corrected: true };
    });

    const functionCalls = [
      {
        type: "function_call",
        name: "first_lookup",
        arguments: "{}",
        call_id: "call-1",
      },
      {
        type: "function_call",
        name: "failed_lookup",
        arguments: "{\"invalid\":true}",
        call_id: "call-2",
      },
      {
        type: "function_call",
        name: "third_lookup",
        arguments: "{}",
        call_id: "call-3",
      },
    ];
    const capturedInputs: unknown[][] = [];
    const responses = [
      { output: functionCalls, output_text: "" },
      {
        output: [
          {
            type: "function_call",
            name: "failed_lookup",
            arguments: "{\"corrected\":true}",
            call_id: "call-4",
          }
        ],
        output_text: "",
      },
      { output: [], output_text: "done" },
    ];
    const responsesCreate = sinon.stub().callsFake(async (request) => {
      capturedInputs.push(structuredClone(request.input));

      return responses[responsesCreate.callCount - 1];
    });

    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: { create: responsesCreate },
    } as unknown as OpenAI;
    const runApprovalService = {
      evaluateToolCallBatch: sinon.stub().resolves({ kind: "allow" }),
    };

    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService(true) as any,
      testPromptTemplates,
      runApprovalService as any,
    );

    await service.getResponse({
      messages: [{ role: "user", content: "look things up" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
      runId: "run-1",
    });

    sinon.assert.callCount(execute, 4);
    sinon.assert.calledThrice(responsesCreate);
    expect(execute.getCalls().filter((call) => call.args[0].toolName === "first_lookup")).to.have.length(1);
    expect(execute.getCalls().filter((call) => call.args[0].toolName === "third_lookup")).to.have.length(1);
    expect(capturedInputs[1].filter((item: any) => item.type === "function_call_output")).to.deep.equal([
      {
        type: "function_call_output",
        call_id: "call-1",
        output: JSON.stringify({ first: true }),
      },
      {
        type: "function_call_output",
        call_id: "call-2",
        output: JSON.stringify({
          ok: false,
          error: {
            code: "tool_execution_failed",
            message: "The tool could not be completed safely.",
            retryable: false,
            outcome: "unknown",
          },
        }),
      },
      {
        type: "function_call_output",
        call_id: "call-3",
        output: JSON.stringify({ third: true }),
      },
    ]);
    expect(capturedInputs[1].at(-1)).to.deep.equal({
      role: "user",
      content: TOOL_CORRECTION_INSTRUCTION,
    });
    expect(JSON.stringify(capturedInputs)).not.to.include("private provider failure");
  });

  it("stores safe tool failures before approval and still pauses only gated calls", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub().rejects(new Error("Safe lookup failed"));
    const functionCalls = [
      {
        type: "function_call",
        name: "safe_lookup",
        arguments: "{\"query\":\"weather\"}",
        call_id: "call-safe",
      },
      {
        type: "function_call",
        name: "requires_approval",
        arguments: "{\"target\":\"external-system\"}",
        call_id: "call-gated",
      },
    ];
    const responsesCreate = sinon.stub().resolves({ output: functionCalls, output_text: "" });
    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: { create: responsesCreate },
    } as unknown as OpenAI;
    const checkpoint = {
      id: "checkpoint-1",
      provider: "openai_responses",
      toolCalls: [
        {
          providerCallId: "call-safe",
          toolName: "safe_lookup",
          toolArguments: { query: "weather" },
          toolArgumentsHash: "hash",
          approvalRequired: false,
          approvalStatus: "not_required",
          executionStatus: "pending",
        },
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArguments: { target: "external-system" },
          toolArgumentsHash: "hash",
          approvalRequired: true,
          approvalStatus: "pending",
          executionStatus: "pending",
        },
      ],
    };
    const updatedCheckpoint = {
      ...checkpoint,
      toolCalls: [
        {
          ...checkpoint.toolCalls[0],
          executionStatus: "failed",
          output: { error: "Safe lookup failed" },
          error: "Safe lookup failed",
        },
        checkpoint.toolCalls[1],
      ],
    };
    const runApprovalService = {
      evaluateToolCallBatch: sinon.stub().resolves({
        kind: "approval_required",
        approvalRequest: {
          id: "approval-1",
          checkpointId: "checkpoint-1",
          summary: "Approve write action",
          createdAt: new Date("2026-04-28T00:00:00.000Z"),
          gatedToolCalls: [
            {
              providerCallId: "call-gated",
              toolName: "requires_approval",
              summary: "Approve write action",
              approvalCategory: "write_action",
              requestedPayloadPreview: { target: "external-system" },
            },
          ],
        },
        checkpoint,
      }),
      hashToolArguments: sinon.stub().returns("hash"),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([checkpoint.toolCalls[0]]),
      recordCheckpointToolCallResults: sinon.stub().resolves(updatedCheckpoint),
      buildCompletedToolCalls: sinon.stub().returns([
        {
          providerCallId: "call-safe",
          toolName: "safe_lookup",
          executionStatus: "failed",
          displayArguments: {
            value: { query: "weather" },
            redactions: [],
            collapsed: [],
          },
          requestedPayloadPreview: { query: "weather" },
          outputPreview: { error: "Safe lookup failed" },
          errorPreview: "Safe lookup failed",
        },
      ]),
    };

    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService(true) as any,
      testPromptTemplates,
      runApprovalService as any,
    );

    const result = await service.getResponse({
      messages: [{ role: "user", content: "do two things" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
      runId: "run-1",
    });

    expect((result as any).kind).to.equal("approval_required");
    expect((result as any).event.completedToolCalls).to.deep.equal([
      {
        providerCallId: "call-safe",
        toolName: "safe_lookup",
        executionStatus: "failed",
        displayArguments: {
          value: { query: "weather" },
          redactions: [],
          collapsed: [],
        },
        requestedPayloadPreview: { query: "weather" },
        outputPreview: { error: "Safe lookup failed" },
        errorPreview: "Safe lookup failed",
      },
    ]);
    sinon.assert.calledOnce(execute);
    expect(runApprovalService.recordCheckpointToolCallResults.firstCall.args[1]).to.deep.equal([
      {
        providerCallId: "call-safe",
        executionStatus: "failed",
        output: {
          ok: false,
          error: {
            code: "tool_execution_failed",
            message: "The tool could not be completed safely.",
            retryable: false,
            outcome: "unknown",
          },
        },
        error: "tool_execution_failed",
      },
    ]);
  });

  it("resumes from a batch checkpoint by reusing stored safe outputs and executing pending gated calls", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub();

    execute.resolves({ created: true });

    const responsesCreate = sinon.stub().resolves({ output: [], output_text: "done" });
    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: { create: responsesCreate },
    } as unknown as OpenAI;
    const checkpoint = {
      id: "checkpoint-1",
      runId: "run-1",
      approvalRequestId: "approval-1",
      provider: "openai_responses",
      status: "approved",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 1,
      continuationDelta: [
        {
          type: "function_call",
          call_id: "call-safe",
          name: "safe_lookup",
          arguments: '{"query":"weather"}'
        }
      ],
      toolCalls: [
        {
          providerCallId: "call-safe",
          toolName: "safe_lookup",
          toolArguments: { query: "weather" },
          toolArgumentsHash: "hash",
          approvalRequired: false,
          approvalStatus: "not_required",
          executionStatus: "succeeded",
          output: { weather: "sunny" },
        },
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArguments: { target: "external-system" },
          toolArgumentsHash: "hash",
          approvalRequired: true,
          approvalStatus: "approved",
          executionStatus: "pending",
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
      consumedAt: null,
    } as any;
    const runApprovalService = {
      markCheckpointExecuting: sinon.stub().resolves({ ...checkpoint, status: "executing" }),
      markCheckpointConsumed: sinon.stub().callsFake(async () => ({
        ...checkpoint,
        status: "consumed",
        toolCalls: checkpoint.toolCalls.map((call: any) => ({
          ...call,
          executionStatus: call.executionStatus === "pending"
            ? call.approvalStatus === "rejected" ? "skipped" : "succeeded"
            : call.executionStatus,
        })),
      })),
      hashToolArguments: sinon.stub().returns("hash"),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([checkpoint.toolCalls[1]]),
      recordCheckpointToolCallResults: sinon.stub().resolves(checkpoint),
    };

    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService(true) as any,
      testPromptTemplates,
      runApprovalService as any,
    );

    await service.getResponse({
      messages: [{ role: "user", content: "continue" }],
      model: "openai/gpt-6-astra",
      settings: { reasoningEffort: "xhigh", temperature: 0.6, topP: 0.8 },
      userId: "user-1",
      conversationId: "conv-1",
      approvalResumeCheckpoint: checkpoint,
    });

    sinon.assert.calledOnce(execute);
    sinon.assert.calledOnce(runApprovalService.markCheckpointExecuting);
    sinon.assert.calledOnce(runApprovalService.markCheckpointConsumed);
    sinon.assert.calledOnce(runApprovalService.recordCheckpointToolCallResults);
    expect(responsesCreate.firstCall.args[0].reasoning.effort).to.equal("xhigh");
    expect(responsesCreate.firstCall.args[0]).not.to.have.property("temperature");
    expect(responsesCreate.firstCall.args[0]).not.to.have.property("top_p");
    expect(responsesCreate.firstCall.args[0].input.at(-1)).to.include({ role: "developer" });
    expect(responsesCreate.firstCall.args[0].input.at(-1).content).to.include("GAIA approval checkpoint outcome");

    flushLatencyDiagnostics();

    const observation = loggerService.info.getCalls().find(call => call.args[1]?.stage === "model.approval_context");

    expect(observation?.args[1]).to.include({
      approvalContextExpectedCount: 1,
      approvalContextMatchedCount: 1,
      approvalContextPresent: true,
      approvalContextMatches: true
    });
    expect(responsesCreate.firstCall.args[0].input.slice(0, -1)).to.deep.equal([
      { role: "user", content: "continue" },
      {
        type: "function_call",
        call_id: "call-safe",
        name: "safe_lookup",
        arguments: '{"query":"weather"}'
      },
      {
        type: "function_call_output",
        call_id: "call-safe",
        output: JSON.stringify({ weather: "sunny" }),
      },
      {
        type: "function_call_output",
        call_id: "call-gated",
        output: JSON.stringify({ created: true }),
      },
    ]);
  });

  it("resumes a rejected checkpoint by reusing safe outputs and sending rejected gated outputs", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub();
    const responsesCreate = sinon.stub().resolves({ output: [], output_text: "done" });
    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: { create: responsesCreate },
    } as unknown as OpenAI;
    const checkpoint = {
      id: "checkpoint-1",
      runId: "run-1",
      approvalRequestId: "approval-1",
      provider: "openai_responses",
      status: "rejected",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 1,
      continuationDelta: [
        {
          type: "function_call",
          call_id: "call-safe",
          name: "safe_lookup",
          arguments: '{"query":"weather"}'
        }
      ],
      toolCalls: [
        {
          providerCallId: "call-safe",
          toolName: "safe_lookup",
          toolArguments: { query: "weather" },
          toolArgumentsHash: "hash",
          approvalRequired: false,
          approvalStatus: "not_required",
          executionStatus: "succeeded",
          output: { weather: "sunny" },
        },
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArguments: { target: "external-system" },
          toolArgumentsHash: "hash",
          approvalRequired: true,
          approvalStatus: "rejected",
          executionStatus: "pending",
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
      consumedAt: null,
    } as any;
    const runApprovalService = {
      markCheckpointExecuting: sinon.stub().resolves(checkpoint),
      markCheckpointConsumed: sinon.stub().callsFake(async () => ({
        ...checkpoint,
        status: "consumed",
        toolCalls: checkpoint.toolCalls.map((call: any) => ({
          ...call,
          executionStatus: call.executionStatus === "pending"
            ? call.approvalStatus === "rejected" ? "skipped" : "succeeded"
            : call.executionStatus,
        })),
      })),
      hashToolArguments: sinon.stub().returns("hash"),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([checkpoint.toolCalls[0]]),
      recordCheckpointToolCallResults: sinon.stub().resolves(checkpoint),
    };

    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService(true) as any,
      testPromptTemplates,
      runApprovalService as any,
    );

    await service.getResponse({
      messages: [{ role: "user", content: "continue" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
      approvalResumeCheckpoint: checkpoint,
    });

    sinon.assert.notCalled(execute);
    sinon.assert.calledOnce(runApprovalService.recordCheckpointToolCallResults);
    expect(responsesCreate.firstCall.args[0].input.at(-1)).to.include({ role: "developer" });
    expect(responsesCreate.firstCall.args[0].input.at(-1).content).to.include("GAIA approval checkpoint outcome");

    flushLatencyDiagnostics();

    const observation = loggerService.info.getCalls().find(call => call.args[1]?.stage === "model.approval_context");

    expect(observation?.args[1]).to.include({
      approvalContextExpectedCount: 1,
      approvalContextMatchedCount: 1,
      approvalContextPresent: true,
      approvalContextMatches: true
    });
    expect(responsesCreate.firstCall.args[0].input.slice(0, -1)).to.deep.equal([
      { role: "user", content: "continue" },
      {
        type: "function_call",
        call_id: "call-safe",
        name: "safe_lookup",
        arguments: '{"query":"weather"}'
      },
      {
        type: "function_call_output",
        call_id: "call-safe",
        output: JSON.stringify({ weather: "sunny" }),
      },
      {
        type: "function_call_output",
        call_id: "call-gated",
        output: JSON.stringify({
          ok: false,
          error: {
            code: "tool_approval_rejected",
            message: "The user rejected this tool call.",
            retryable: false,
            outcome: "not_executed",
          },
        }),
      },
    ]);
  });

  it("resumes an approved checkpoint with a failed safe call and approved gated call", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub().resolves({ created: true });
    const responsesCreate = sinon.stub().resolves({ output: [], output_text: "done" });
    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: { create: responsesCreate },
    } as unknown as OpenAI;
    const checkpoint = {
      id: "checkpoint-1",
      runId: "run-1",
      approvalRequestId: "approval-1",
      provider: "openai_responses",
      status: "approved",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 1,
      continuationDelta: [
        {
          type: "function_call",
          call_id: "call-safe",
          name: "safe_lookup",
          arguments: '{"query":"weather"}'
        }
      ],
      toolCalls: [
        {
          providerCallId: "call-safe",
          toolName: "safe_lookup",
          toolArguments: { query: "weather" },
          toolArgumentsHash: "hash",
          approvalRequired: false,
          approvalStatus: "not_required",
          executionStatus: "failed",
          output: { error: "Safe lookup failed" },
          error: "Safe lookup failed",
        },
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArguments: { target: "external-system" },
          toolArgumentsHash: "hash",
          approvalRequired: true,
          approvalStatus: "approved",
          executionStatus: "pending",
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
      consumedAt: null,
    } as any;
    const runApprovalService = {
      markCheckpointExecuting: sinon.stub().resolves({ ...checkpoint, status: "executing" }),
      markCheckpointConsumed: sinon.stub().callsFake(async () => ({
        ...checkpoint,
        status: "consumed",
        toolCalls: checkpoint.toolCalls.map((call: any) => ({
          ...call,
          executionStatus: call.executionStatus === "pending"
            ? call.approvalStatus === "rejected" ? "skipped" : "succeeded"
            : call.executionStatus,
        })),
      })),
      hashToolArguments: sinon.stub().returns("hash"),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([checkpoint.toolCalls[1]]),
      recordCheckpointToolCallResults: sinon.stub().resolves(checkpoint),
    };

    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService(true) as any,
      testPromptTemplates,
      runApprovalService as any,
    );

    await service.getResponse({
      messages: [{ role: "user", content: "continue" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
      approvalResumeCheckpoint: checkpoint,
    });

    sinon.assert.calledOnce(execute);
    expect(responsesCreate.firstCall.args[0].input.at(-1)).to.include({ role: "developer" });
    expect(responsesCreate.firstCall.args[0].input.at(-1).content).to.include("GAIA approval checkpoint outcome");

    flushLatencyDiagnostics();

    const observation = loggerService.info.getCalls().find(call => call.args[1]?.stage === "model.approval_context");

    expect(observation?.args[1]).to.include({
      approvalContextExpectedCount: 1,
      approvalContextMatchedCount: 1,
      approvalContextPresent: true,
      approvalContextMatches: true
    });
    expect(responsesCreate.firstCall.args[0].input.slice(0, -1)).to.deep.equal([
      { role: "user", content: "continue" },
      {
        type: "function_call",
        call_id: "call-safe",
        name: "safe_lookup",
        arguments: '{"query":"weather"}'
      },
      {
        type: "function_call_output",
        call_id: "call-safe",
        output: JSON.stringify({ error: "Safe lookup failed" }),
      },
      {
        type: "function_call_output",
        call_id: "call-gated",
        output: JSON.stringify({ created: true }),
      },
    ]);
  });

  it("blocks duplicate approval resume when another worker has claimed the gated call", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub();
    const responsesCreate = sinon.stub();
    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: { create: responsesCreate },
    } as unknown as OpenAI;
    const checkpoint = {
      id: "checkpoint-1",
      runId: "run-1",
      approvalRequestId: "approval-1",
      provider: "openai_responses",
      status: "approved",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 1,
      continuationDelta: [],
      toolCalls: [
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArguments: { target: "external-system" },
          toolArgumentsHash: "hash",
          approvalRequired: true,
          approvalStatus: "approved",
          executionStatus: "pending",
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
      consumedAt: null,
    } as any;
    const runApprovalService = {
      markCheckpointExecuting: sinon.stub().resolves({ ...checkpoint, status: "executing" }),
      markCheckpointConsumed: sinon.stub().rejects(new Error("Blocked checkpoint must not be consumed")),
      hashToolArguments: sinon.stub().returns("hash"),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([]),
      recordCheckpointToolCallResults: sinon.stub().resolves(checkpoint),
    };

    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService(true) as any,
      testPromptTemplates,
      runApprovalService as any,
    );

    await expect(service.getResponse({
      messages: [{ role: "user", content: "continue" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
      approvalResumeCheckpoint: checkpoint,
    })).to.be.rejectedWith("outcome needs reconciliation");

    sinon.assert.notCalled(execute);
    sinon.assert.notCalled(responsesCreate);
    sinon.assert.notCalled(runApprovalService.recordCheckpointToolCallResults);
  });

  it("blocks approval resume when checkpoint tool arguments no longer match their hash", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub();
    const responsesCreate = sinon.stub().resolves({ output: [], output_text: "done" });
    const client = {
      apiKey: "test-key",
      baseURL: "https://api.openai.com/v1",
      responses: { create: responsesCreate },
    } as unknown as OpenAI;
    const runApprovalService = {
      markCheckpointExecuting: sinon.stub().callsFake(async (checkpointId: string) => ({
        id: checkpointId,
        runId: "run-1",
        approvalRequestId: "approval-1",
        provider: "openai_responses",
        status: "approved",
        baseSnapshotRunId: "run-1",
        baseMessageCount: 1,
        continuationDelta: [],
        toolCalls: [
          {
            providerCallId: "call-gated",
            toolName: "requires_approval",
            toolArguments: { target: "external-system" },
            toolArgumentsHash: "original-hash",
            approvalRequired: true,
            approvalStatus: "approved",
            executionStatus: "pending",
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
        consumedAt: null,
      })),
      markCheckpointConsumed: sinon.stub().rejects(new Error("Blocked checkpoint must not be consumed")),
      hashToolArguments: sinon.stub().returns("changed-hash"),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([]),
      recordCheckpointToolCallResults: sinon.stub().resolves(),
    };

    const service = new OpenAIResponsesApiService(
      loggerService,
      client,
      { execute } as any,
      { toTools: sinon.stub().returns([]) } as any,
      makeConfigService(true) as any,
      testPromptTemplates,
      runApprovalService as any,
    );

    await expect(service.getResponse({
      messages: [{ role: "user", content: "continue" }],
      model: "openai/gpt-5.4",
      userId: "user-1",
      approvalResumeCheckpoint: {
        id: "checkpoint-1",
        runId: "run-1",
        approvalRequestId: "approval-1",
        provider: "openai_responses",
        status: "approved",
        baseSnapshotRunId: "run-1",
        baseMessageCount: 1,
        continuationDelta: [],
        toolCalls: [
          {
            providerCallId: "call-gated",
            toolName: "requires_approval",
            toolArguments: { target: "external-system" },
            toolArgumentsHash: "original-hash",
            approvalRequired: true,
            approvalStatus: "approved",
            executionStatus: "pending",
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
        consumedAt: null,
      },
    })).to.be.rejectedWith("Approval checkpoint arguments changed");

    sinon.assert.notCalled(execute);
    sinon.assert.notCalled(responsesCreate);
    sinon.assert.notCalled(runApprovalService.markCheckpointConsumed);
  });
});
