import { expect } from "chai";
import sinon from "sinon";
import { rejects } from 'node:assert/strict';
import { ConfigService } from "@gaia-framework/config";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { ClaudeChatMessageMapper } from "../../../../mappers/chat/anthropic/ClaudeChatMessageMapper.js";
import { ClaudeChatMessageTransformer } from "../../../../transformers/anthropic/ClaudeChatMessageTransformer.js";
import { DefaultToolExecutor } from "../../../tools/executors/DefaultToolExecutor.js";
import { AnthropicLLMProvider } from "./AnthropicLLMProvider.js";
import { AnthropicService } from "./AnthropicService.js";
import { AIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import { LLMResponseIncompleteError } from "../../../../../domain/errors/LLMResponseIncompleteError.js";
import { VoiceContextSuspended } from "../../../../../domain/errors/VoiceContextSuspended.js";
import type { ToolInvocationService } from "../../../../../domain/services/tools/ToolInvocationService.js";
import Anthropic from "@anthropic-ai/sdk";
import type { AnthropicMessageStream } from "./AnthropicMessageStream.js";
import { anthropicModelInfo } from "./AnthropicConfig.js";
import { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";
import type { RunExecutionSession } from "../../../../../domain/services/runs/RunExecutionSession.js";
import { ToolRoundBudget } from "../../../../../domain/services/runs/ToolRoundBudget.js";
import { CONTEXT_SUMMARY_INSTRUCTIONS } from "../../context/PortableContextAdapter.js";

describe("AnthropicLLMProvider instruction support", () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  const outputSchema = { name: 'private_review', schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false } };

  for (const streaming of [false, true]) {
    const mode = streaming ? 'streaming' : 'buffered';
    const providerModel = streaming ? 'claude-opus-5-6' : 'claude-sonnet-5-6';
    const model = `anthropic/${providerModel}`;

    it(`exposes only the last Claude 5.6 JSON text block in a ${mode} response`, async () => {
      const answer = '{"answer":"complete"}';
      const { provider } = createProviderWithSdk(async () => textStreamResponse(providerModel, 'end_turn', ['{"answer":"draft', answer]));

      const input = { messages, model, userId: 'user', outputSchema };
      const events = [];
      for await (const event of streaming ? provider.getResponseStream(input) : provider.getResponseEvents(input)) events.push(event);

      expect(events.map(event => event.type)).to.deep.equal(['message.completed']);
      expect(events[0]).to.have.nested.property('message.content').deep.equal([{ type: 'text', text: answer, contentItemId: 'gaia_text_1' }]);
    });

    for (const reason of ['schema_enforcement_failed', 'stop_sequence', 'max_tokens', 'end_turn'] as const) {
      const expected = reason === 'end_turn' ? 'anthropic_missing_schema_text' : `anthropic_${reason}`;
      it(`discards Claude 5.6 ${mode} schema output on ${expected} without retrying`, async () => {
        const texts = reason === 'end_turn' ? ['{"answer":"draft"}', ' '] : ['invalid'];
        const transport = sandbox.stub().callsFake(async () => textStreamResponse(providerModel, reason, texts));
        const { provider } = createProviderWithSdk(transport);

        const input = { messages, model, userId: 'user', outputSchema };
        await rejects(async () => {
          for await (const event of streaming ? provider.getResponseStream(input) : provider.getResponseEvents(input)) expect.fail(event.type);
        }, { name: 'LLMResponseIncompleteError', reason: expected });
        sinon.assert.calledOnce(transport);
      });
    }

    it(`propagates schema without tools in ${mode} private responses`, async () => {
      const { anthropicService, provider } = createProvider();
      const native = anthropicMessage('response', 'end_turn', [{ type: 'text', text: '{"answer":"complete"}', citations: null }]);

      anthropicService.createToolMessage.resolves(native);
      anthropicService.createToolMessageStream.returns(streamFixture([
        { type: 'message_start', message: { ...native, content: [], stop_reason: null } },
        messageDelta('end_turn'), { type: 'message_stop' },
      ], native));

      const input = { messages, model: 'anthropic/claude-sonnet-4-6', userId: 'user', tools: [], outputSchema, requireCompleteOutput: true };
      const events = [];

      for await (const event of streaming ? provider.getResponseStream(input) : provider.getResponseEvents(input)) events.push(event);

      const request = streaming ? anthropicService.createToolMessageStream : anthropicService.createToolMessage;

      expect(request.firstCall.args[7]).to.equal(outputSchema);
      expect(request.firstCall.args[2]).to.deep.equal([]);
      expect(events.at(-1)?.type).to.equal('message.completed');
    });

    it(`rejects schema with tools before ${mode} requests`, async () => {
      const { anthropicService, toolExecutor, provider } = createProvider();
      let failure: unknown;
      const input = { messages, model: 'anthropic/claude-sonnet-4-6', userId: 'user', tools: [{ name: 'lookup' }], outputSchema };

      try { for await (const event of streaming ? provider.getResponseStream(input) : provider.getResponseEvents(input)) expect.fail(event.type); }
      catch (error) { failure = error; }

      expect(failure).to.have.property('code', 'provider_request_rejected');
      sinon.assert.notCalled(anthropicService.createToolMessage);
      sinon.assert.notCalled(anthropicService.createToolMessageStream);
      sinon.assert.notCalled(toolExecutor.execute);
    });
  }

  function createProviderWithSdk(transport: typeof fetch) {
    const { provider, configService, loggerService, toolExecutor } = createProvider();
    const toolProcessor = sandbox.createStubInstance(ToolProcessor);

    toolProcessor.getSchemasForTools.returns([]);
    configService.getString.withArgs('ai.llm.providers.anthropic.apiKey').returns('fixture-key');

    const service = new AnthropicService(loggerService, toolProcessor, configService);
    Reflect.set(service, 'anthropic', new Anthropic({ apiKey: 'fixture-key', maxRetries: 0, fetch: transport }));
    Reflect.set(provider, 'anthropicService', service);
    return { provider, toolExecutor };
  }

  describe('Claude 5.6 SDK tool streams', () => {
    const start = { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call', name: 'write_file', input: {} } };
    const partial = { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"file":"partial","body":"unfinished' } };
    const complete = { ...partial, delta: { type: 'input_json_delta', partial_json: '{"file":"complete","body":"text"}' } };
    const close = { type: 'content_block_stop', index: 0 };
    const stop = { type: 'message_stop' };
    const terminal = [messageDelta('tool_use', 49), stop];
    const invalid = { name: 'LLMResponseIncompleteError', reason: 'anthropic_stream_invalid_tool_input' };

    for (const mode of ['buffered', 'streaming']) {
      for (const scenario of [
        { name: 'truncated tool JSON with a block stop', events: [start, partial, close, ...terminal], expected: invalid },
        {
          name: 'truncated tool JSON without a block stop',
          events: [start, partial, ...terminal],
          expected: { name: 'LLMResponseIncompleteError', reason: 'anthropic_stream_unfinished_tool_block' },
        },
        {
          name: 'a duplicate tool block index',
          events: [start, partial, { ...start, content_block: { ...start.content_block, id: 'second' } }, close, ...terminal],
          expected: invalid,
        },
        {
          name: 'a skipped tool block index',
          events: [{ ...start, index: 1 }, { ...complete, index: 1 }, { ...close, index: 1 }, ...terminal],
          expected: invalid,
        },
        { name: 'a tool input delta after the block closed', events: [start, close, partial, ...terminal], expected: invalid },
        {
          name: 'a refusal midway through a tool call',
          events: [start, partial, close, messageDelta('refusal', 49), stop],
          expected: { code: 'provider_request_rejected', retryable: false },
        },
        { name: 'a missing message_stop after final usage', events: [start, complete, close, messageDelta('tool_use', 49)], expected: Error },
      ]) {
        it(`rejects ${scenario.name} and reports usage once in ${mode} mode`, async () => {
          const native = anthropicMessage('partial-call', 'tool_use', []);
          native.usage.input_tokens = 125;
          native.usage.output_tokens = 0;
          const transport = sandbox.stub().callsFake(async () => eventStreamResponse([
            { type: 'message_start', message: { ...native, model: 'claude-sonnet-5-6', stop_reason: null } },
            ...scenario.events,
          ]));
          const { provider, toolExecutor } = createProviderWithSdk(transport);
          const onModelUsage = sandbox.stub().resolves();
          const input = { messages, model: 'anthropic/claude-sonnet-5-6', userId: 'user', toolExecutionContext: { userId: 'user', onModelUsage } };
          const events: (string | undefined)[] = [];

          await rejects(async () => {
            if (mode === 'buffered') await provider.getResponse(input);
            else for await (const event of provider.getResponseStream(input)) events.push(event.type);
          }, scenario.expected);

          expect(events).not.to.include('message.completed');
          sinon.assert.calledOnce(transport);
          sinon.assert.calledOnce(onModelUsage);
          expect(onModelUsage.firstCall.args[0]).to.include({ inputTokens: 125, outputTokens: 49 });
          sinon.assert.notCalled(toolExecutor.execute);
        });
      }
    }
  });

  for (const mode of ['response', 'events', 'stream'] as const) {
    it(`rejects BA thinking-only private audit truncation through real SDK ${mode} without repair or a completed answer`, async () => {
      const native = anthropicMessage('thinking-only-audit', 'max_tokens', [
        { type: 'thinking', thinking: 'Private bounded audit reasoning.', signature: 'private-signature' },
      ]);

      native.model = 'claude-haiku-5-5';
      native.usage.output_tokens = 4096;
      native.usage.output_tokens_details = { thinking_tokens: 4096 };

      const transport = sandbox.stub().callsFake(async (_input: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));

        expect(body).to.include({ model: 'claude-haiku-5-5', max_tokens: 4096 });
        expect(body.thinking).to.deep.equal({ type: 'adaptive', display: 'summarized' });
        expect(body.output_config).to.deep.equal({ effort: 'medium', format: { type: 'json_schema', schema: outputSchema.schema } });

        return thinkingOnlyTransportResponse(native, body.stream === true);
      });

      const { provider, toolExecutor } = createProviderWithSdk(transport);

      const repair = sandbox.stub().rejects(new Error('An incomplete private response must not reach parsing or repair.'));
      const options = { messages, model: 'anthropic/claude-haiku-5-5', userId: 'user', tools: [], outputSchema,
        settings: { maxTokens: 4096, reasoningEffort: 'medium' as const }, requireCompleteOutput: true, beforeFinalCandidate: repair };
      const events = [];
      let failure: unknown;

      try {
        if (mode === 'response') await provider.getResponse(options);
        else for await (const event of mode === 'stream' ? provider.getResponseStream(options) : provider.getResponseEvents(options)) events.push(event);
      } catch (error) { failure = error; }

      expect(failure).to.be.instanceOf(LLMResponseIncompleteError).and.have.property('reason', 'anthropic_max_tokens');
      expect(events.some(event => event.type === 'message.completed' || event.type === 'message.delta')).to.equal(false);
      expect(JSON.stringify(events)).not.to.include('private-signature');
      sinon.assert.calledOnce(transport);
      sinon.assert.notCalled(repair);
      sinon.assert.notCalled(toolExecutor.execute);
    });
  }

  it('advertises schemas only for configured supported direct Claude profiles', () => {
    const { provider } = createProvider();

    for (const model of anthropicModelInfo) expect(provider.supportsStructuredOutput(model.id), model.id).to.equal(true);

    for (const model of ['anthropic/claude-3-7-sonnet', 'claude-sonnet-4-6', 'azure_foundry/claude-sonnet-4-6', 'anthropic/unknown']) {
      expect(provider.supportsStructuredOutput(model), model).to.equal(false);
    }
  });

  for (const streaming of [false, true]) {
    for (const supportsTools of [false, true]) {
      for (const maxTokens of [undefined, 4096]) {
        it(`forwards ${maxTokens ?? 'unset'} maxTokens and abort signal through ${streaming ? 'streaming' : 'buffered'} ${supportsTools ? 'tool' : 'plain'} requests`, async () => {
          const { anthropicService, provider } = createProvider();
          const model = 'anthropic/claude-sonnet-5';
          const info = anthropicModelInfo.find(candidate => candidate.id === model)!;

          sandbox.stub(info, 'supportsTools').value(supportsTools);

          const native = anthropicMessage('response', 'end_turn', [{ type: 'text', text: 'Response', citations: null }]);
          const stream = streamFixture([
            { type: 'message_start', message: { ...native, content: [], stop_reason: null } },
            messageDelta('end_turn'), { type: 'message_stop' },
          ], native);

          anthropicService.createToolMessageStream.returns(stream);
          anthropicService.createMessageStream.returns(stream);

          const controller = new AbortController();
          const options = { messages, model, userId: 'user', tools: [], settings: { maxTokens, reasoningEffort: 'low' as const }, abortSignal: controller.signal };

          for await (const event of streaming ? provider.getResponseStream(options) : provider.getResponseEvents(options)) {
            expect(event.type).not.to.equal('approval.required');
          }

          const request = streaming
            ? supportsTools ? anthropicService.createToolMessageStream : anthropicService.createMessageStream
            : supportsTools ? anthropicService.createToolMessage : anthropicService.createMessage;

          sinon.assert.calledOnce(request);
          expect(request.firstCall.args[supportsTools ? 4 : 3]).to.equal(maxTokens ?? 128_000);
          expect(request.firstCall.args[supportsTools ? 5 : 4]).to.equal(controller.signal);
          expect(request.firstCall.args[supportsTools ? 6 : 5]).to.equal('low');

          if (supportsTools) expect(request.firstCall.args[2]).to.deep.equal([]);
        });
      }
    }
  }

  for (const streaming of [false, true]) {
    it(`keeps the reviewed canonical message through ${streaming ? 'streaming' : 'buffered'} projection`, async () => {
      const { anthropicService, provider } = createProvider();
      const native = anthropicMessage('candidate', 'end_turn', [{ type: 'text', text: 'Unverified draft', citations: null }]);

      anthropicService.createToolMessageStream.returns(streamFixture([
        { type: 'message_start', message: { ...native, content: [], stop_reason: null } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Unverified draft' } },
        messageDelta('end_turn'), { type: 'message_stop' },
      ], native));

      const review = sandbox.stub().resolves({ kind: 'final', message: { id: 'reviewed-message', role: 'assistant',
          content: [{ type: 'text', text: 'Verified answer' }] } });
      const events = [];
      const options = { messages, model: 'anthropic/claude-sonnet-4-6', userId: 'user', beforeFinalCandidate: review,
        tools: [], settings: { maxTokens: 4096 },
        assistantContentPrefix: [{ type: 'reasoning_text' as const, text: 'Earlier reasoning', contentItemId: 'existing-reasoning' }] };

      for await (const event of streaming ? provider.getResponseStream(options) : provider.getResponseEvents(options)) events.push(event);

      const terminal = events.at(-1);

      if (!terminal || !('message' in terminal) || !terminal.message) expect.fail('Expected canonical terminal message');

      expect(terminal.message.id).to.equal('reviewed-message');
      expect(terminal.message.content).to.deep.include({ type: 'reasoning_text', text: 'Earlier reasoning', contentItemId: 'existing-reasoning' });
      expect(JSON.stringify(terminal.message.content)).to.include('Verified answer').and.not.include('Unverified draft');
      expect(events.some(event => event.type === 'message.delta')).to.equal(false);
      sinon.assert.calledOnce(review);

      const request = streaming ? anthropicService.createToolMessageStream : anthropicService.createToolMessage;

      expect(request.firstCall.args[4]).to.equal(4096);
      expect(request.firstCall.args[2]).to.deep.equal([]);
      expect(provider.supportsFinalCandidatePolicy(options.model)).to.equal(true);
    });
  }

  it('rejects an unsupported explicit effort before a request and leaves models without an effort contract unchanged', () => {
    const { provider, anthropicService } = createProvider();

    for (const reasoningEffort of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
      expect(() => provider.validateSettings('anthropic/claude-fable-5-2', { reasoningEffort })).not.to.throw();
      expect(() => provider.validateSettings('anthropic/claude-fable-5-1', { reasoningEffort })).not.to.throw();
    }

    expect(() => provider.validateSettings('anthropic/claude-opus-4-6', { reasoningEffort: 'max' })).not.to.throw();
    expect(() => provider.validateSettings('anthropic/claude-opus-4-6', { reasoningEffort: 'xhigh' }))
      .to.throw(AIExecutionFailure, 'Model anthropic/claude-opus-4-6 does not support reasoning effort "xhigh". Allowed: low, medium, high, max.');
    expect(() => provider.validateSettings('anthropic/claude-opus-5-5', { reasoningEffort: 'none' })).to.throw(AIExecutionFailure);
    expect(() => provider.validateSettings('anthropic/claude-haiku-4-5', { reasoningEffort: 'high' })).not.to.throw();
    expect(() => provider.validateSettings('anthropic/claude-opus-5-5')).not.to.throw();
    sinon.assert.notCalled(anthropicService.createToolMessage);
  });

  for (const entrypoint of ['getResponse', 'getResponseEvents', 'getResponseStream'] as const) {
    it(`rejects an unsupported explicit effort from a direct ${entrypoint} call before any provider request`, async () => {
      const { provider, anthropicService } = createProvider();
      const options = { messages: [], userId: 'user', model: 'anthropic/claude-opus-4-6', settings: { reasoningEffort: 'xhigh' as const } };
      const invoke = async () => {
        if (entrypoint === 'getResponse') await provider.getResponse(options);
        else for await (const _event of provider[entrypoint](options)) { /* consume */ }
      };

      await rejects(invoke(), { code: 'provider_request_rejected' });

      sinon.assert.notCalled(anthropicService.createMessage);
      sinon.assert.notCalled(anthropicService.createMessageStream);
      sinon.assert.notCalled(anthropicService.createToolMessage);
      sinon.assert.notCalled(anthropicService.createToolMessageStream);
    });
  }

  it('resolves the manual-thinking allowance before reservation and retains a supported explicit cap', () => {
    const { provider, anthropicService } = createProvider();

    expect(provider.resolveRequestSettings('anthropic/claude-haiku-4-5').maxTokens).to.equal(64_000);
    expect(provider.resolveRequestSettings('anthropic/claude-haiku-4-5', { maxTokens: 12000 }).maxTokens).to.equal(12000);
    expect(provider.resolveRequestSettings('anthropic/claude-haiku-4-5', { maxTokens: 8192 }).maxTokens).to.equal(8192);
    sinon.assert.notCalled(anthropicService.createToolMessage);
  });

  for (const streaming of [false, true]) {
    it(`rejects delegated manual thinking below its 1025-token minimum in ${streaming ? 'streaming' : 'buffered'} mode`, async () => {
      const { provider, anthropicService } = createProvider();
      const options = {
        messages: [],
        userId: 'user',
        model: 'anthropic/claude-haiku-4-5',
        settings: { maxTokens: 1024 },
        toolExecutionContext: { userId: 'user', subagentBudget: true as const },
      };
      const invoke = async () => {
        if (streaming) for await (const _event of provider.getResponseStream(options)) { /* consume */ }
        else await provider.getResponse(options);
      };

      await rejects(invoke(), { code: 'provider_request_rejected' });

      sinon.assert.notCalled(anthropicService.createToolMessage);
      sinon.assert.notCalled(anthropicService.createToolMessageStream);
    });
  }

  it('preserves the delegated default output allowance for a supported Claude 4.5 call', async () => {
    const { provider, anthropicService } = createProvider();

    await provider.getResponse({
      messages,
      userId: 'user',
      model: 'anthropic/claude-haiku-4-5',
      toolExecutionContext: { userId: 'user', subagentBudget: true }
    });

    expect(anthropicService.createToolMessage.firstCall.args[4]).to.equal(8192);
  });

  for (const rejected of [false, true]) {
    it(`independently admits bounded delegated Anthropic compaction before dispatch (${rejected ? 'denied' : 'admitted'})`, async () => {
      const { provider, anthropicService } = createProvider();
      const settle = sandbox.stub().resolves();
      const reservation = sandbox.stub().resolves(settle);
      const denied = new Error('Shared request budget exhausted');

      if (rejected) reservation.rejects(denied);

      const summary = {
        objective: 'Finish',
        constraints: [],
        decisions: [],
        completedWork: [],
        remainingWork: [],
        resources: []
      };

      anthropicService.countTokens.resolves(50);
      anthropicService.summarizeContext.resolves(anthropicMessage('summary', 'end_turn', [
        { type: 'text', text: JSON.stringify(summary), citations: null },
      ]));
      const session: RunExecutionSession = {
        authority: { runId: 'run', ownerId: 'worker' },
        toolRoundBudget: new ToolRoundBudget(5),
        prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
        getPreparedInput: () => [],
        prepareRequest: async (_binding, input, adapter) => adapter!.compact(input, 100_000),
      };
      const context = {
        userId: 'user',
        subagentBudget: true as const,
        executionSession: session,
        reserveAdditionalModelRequest: reservation
      };
      const pending = provider.getResponse({
        userId: 'user',
        model: 'anthropic/claude-sonnet-4-6',
        settings: { maxTokens: 2048 },
        messages: Array.from({ length: 8 }, () => messages[1]),
        toolExecutionContext: context,
      });

      if (rejected) {
        await rejects(pending, error => error === denied);

        sinon.assert.notCalled(anthropicService.summarizeContext);
        sinon.assert.notCalled(anthropicService.createToolMessage);
        sinon.assert.notCalled(settle);
      } else {
        await pending;

        sinon.assert.callOrder(reservation, anthropicService.summarizeContext, settle, anthropicService.createToolMessage);
        sinon.assert.calledOnceWithExactly(settle, { inputTokens: 1, outputTokens: 1, cachedInputTokens: undefined });
        expect(anthropicService.summarizeContext.firstCall.args[3]).to.equal(2048);
        expect(anthropicService.summarizeContext.firstCall.args[5]).to.equal(context);
      }

      sinon.assert.calledOnceWithExactly(reservation, 2048);
    });
  }

  it("propagates a held Anthropic tool without replacing it with a failed result", async () => {
    const { anthropicService, toolExecutor, provider } = createProvider();
    const suspension = new VoiceContextSuspended('task', 'hold', 'Which location?');

    toolExecutor.execute.rejects(suspension);
    anthropicService.createToolMessage.resolves({
      id: 'response',
      stop_reason: 'tool_use',
      content: [
        {
          type: 'tool_use',
          id: 'original-call',
          name: 'weather',
          input: { city: 'Monroe' }
        },
      ]
    } as never);

    let failure: unknown;

    try {
      for await (const event of provider.getResponseEvents({
        messages,
        runId: 'run',
        model: 'anthropic/claude-sonnet-4-6',
        userId: 'user',
        tools: [{ name: 'weather' }]
      }))
        expect(event.type).not.to.equal('message.completed');
    } catch (error) {
      failure = error;
    }

    expect(failure).to.equal(suspension);
    sinon.assert.calledOnce(toolExecutor.execute);
    sinon.assert.calledOnce(anthropicService.createToolMessage);
  });

  function createProvider(approval?: {
    runApprovalService: object;
    continuationProtector: object;
  }) {
    const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);
    const anthropicService = sandbox.createStubInstance(AnthropicService);
    const transformer = sandbox.createStubInstance(ClaudeChatMessageTransformer);
    const configService = sandbox.createStubInstance(ConfigService);
    const loggerService: LoggerService = {
      debug: sandbox.stub(),
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    };

    configService.getNumber.withArgs("ai.llm.options.maxToolCallIterations").returns(5);

    const toolInvocationService: ToolInvocationService = {
      recordProviderToolInvocation: sandbox.stub(),
      updateProviderToolInvocation: sandbox.stub(),
      pruneProviderRefsForTerminalRuns: sandbox.stub(),
    };

    transformer.transformChatMessage.callsFake(async message => message);
    anthropicService.createMessage.resolves({
      content: [{ type: 'text', text: 'Response' }],
      stop_reason: 'end_turn',
    } as never);
    anthropicService.createToolMessage.resolves({
      content: [{ type: 'text', text: 'Response' }],
      stop_reason: 'end_turn',
    } as never);

    return {
      anthropicService,
      configService,
      loggerService,
      toolExecutor,
      toolInvocationService,
      provider: new AnthropicLLMProvider(
        toolExecutor,
        loggerService,
        anthropicService,
        transformer,
        new ClaudeChatMessageMapper(),
        configService,
        toolInvocationService,
        approval?.runApprovalService as never,
        approval?.continuationProtector as never,
      ),
    };
  }

  const messages = [
    { role: 'system' as const, content: [{ type: 'text' as const, text: 'Stored guidance' }] },
    { role: 'user' as const, content: [{ type: 'text' as const, text: 'Hello' }] },
  ];

  it("derives top-level instructions for a supporting model", async () => {
    const { anthropicService, provider } = createProvider();

    await provider.getResponse({
      messages,
      model: 'anthropic/claude-haiku-4-5',
      userId: 'user-1',
    });

    expect(anthropicService.createToolMessage.firstCall.args[3]).to.equal('Stored guidance');
  });

  it("gives explicit instructions precedence for a supporting model", async () => {
    const { anthropicService, provider } = createProvider();

    await provider.getResponse({
      messages,
      model: 'anthropic/claude-haiku-4-5',
      userId: 'user-1',
      instructions: 'Explicit guidance',
    });

    expect(anthropicService.createToolMessage.firstCall.args[3]).to.equal('Explicit guidance');
  });

  for (const scenario of [
    { streaming: false, tools: true, method: 'createToolMessage', maxIndex: 4 },
    { streaming: false, tools: false, method: 'createMessage', maxIndex: 3 },
    { streaming: true, tools: true, method: 'createToolMessageStream', maxIndex: 4 },
    { streaming: true, tools: false, method: 'createMessageStream', maxIndex: 3 },
  ] as const) {
    it(`honors the requested output ceiling in ${scenario.method}`, async () => {
      const { anthropicService, provider } = createProvider();
      const model = anthropicModelInfo.find(item => item.id === 'anthropic/claude-sonnet-4-6')!;

      sandbox.stub(model, 'supportsTools').value(scenario.tools);

      const final = anthropicMessage('final', 'end_turn', [{ type: 'text', text: 'Done', citations: null }]);
      const responseStream = streamFixture([
        { type: 'message_start', message: { ...final, content: [], stop_reason: null } }, messageDelta('end_turn'), { type: 'message_stop' },
      ], final);

      anthropicService.createMessageStream.returns(responseStream);
      anthropicService.createToolMessageStream.returns(responseStream);

      let reservation: number | undefined;
      const executionSession: RunExecutionSession = {
        prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
        getPreparedInput: () => [],
        authority: { runId: 'run', ownerId: 'user-1' },
        toolRoundBudget: new ToolRoundBudget(5),
        prepareRequest: async (_binding, input, adapter) => {
          reservation = adapter?.reservedOutputTokens;

          return [...input];
        },
      };
      const options = {
        messages,
        model: model.id,
        userId: 'user-1',
        settings: { maxTokens: 4096 },
        toolExecutionContext: { userId: 'user-1', executionSession }
      };

      if (scenario.streaming) {
        for await (const event of provider.getResponseStream(options))
          expect(event).to.have.property('type');
      } else {
        await provider.getResponse(options);
      }

      expect(anthropicService[scenario.method].firstCall.args[scenario.maxIndex]).to.equal(4096);

      expect(reservation).to.equal(4096);
    });
  }

  it('reserves each Claude model maximum when no output setting is supplied', () => {
    const { provider } = createProvider();

    for (const model of anthropicModelInfo) {
      expect(provider.resolveRequestSettings(model.id).maxTokens, model.id).to.equal(model.maxOutputTokens);
    }
  });

  it('forwards the full output allowance for a Sonnet 5.5 tool call', async () => {
    const { anthropicService, provider } = createProvider();

    await provider.getResponse({ messages, model: 'anthropic/claude-sonnet-5-5', userId: 'user-1' });

    expect(anthropicService.createToolMessage.firstCall.args[4]).to.equal(128_000);
  });

  it('rejects an impossible manual thinking budget without increasing the requested allowance', async () => {
    const { anthropicService, provider } = createProvider();
    const options = { messages, model: 'anthropic/claude-haiku-4-5', userId: 'user-1', settings: { maxTokens: 128 } };

    await rejects(provider.getResponse(options), { code: 'provider_request_rejected' });

    sinon.assert.notCalled(anthropicService.createToolMessage);
  });

  it('rejects invalid or above-capability output settings before calling the provider', async () => {
    const { anthropicService, provider } = createProvider();

    for (const maxTokens of [0, -1, 1.5, NaN, Infinity, 128_001]) {
      await rejects(provider.getResponse({ messages, model: 'anthropic/claude-sonnet-4-6', userId: 'user-1', settings: { maxTokens } }),
        { code: 'provider_request_rejected' });
    }

    sinon.assert.notCalled(anthropicService.createToolMessage);
  });

  it('keeps summary capacity independent of the requested ordinary reply ceiling', async () => {
    const { anthropicService, provider } = createProvider();
    const summary = {
      objective: 'Finish',
      constraints: [],
      decisions: [],
      completedWork: [],
      remainingWork: [],
      resources: []
    };

    anthropicService.countTokens.resolves(50);
    anthropicService.summarizeContext.resolves(anthropicMessage('summary', 'end_turn', [
      { type: 'text', text: JSON.stringify(summary), citations: null },
    ]));

    const executionSession: RunExecutionSession = {
      prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
      getPreparedInput: () => [],
      authority: { runId: 'run', ownerId: 'user-1' },
      toolRoundBudget: new ToolRoundBudget(5),
      prepareRequest: async (_binding, input, adapter) => {
        if (!adapter) throw new Error('Expected the Anthropic adapter');

        expect(adapter.reservedOutputTokens).to.equal(4096);

        return adapter.compact(input, 100_000);
      },
    };

    await provider.getResponse({
      messages: Array.from({ length: 8 }, () => messages[1]),
      model: 'anthropic/claude-sonnet-4-6',
      userId: 'user-1',
      settings: { maxTokens: 4096 },
      toolExecutionContext: { userId: 'user-1', executionSession }
    });

    expect(anthropicService.summarizeContext.firstCall.args[3]).to.equal(99_950);
    expect(anthropicService.createToolMessage.firstCall.args[4]).to.equal(4096);
  });

  it('rejects a truncated streaming tool call before executing any action', async () => {
    const { anthropicService, toolExecutor, provider } = createProvider();
    const final = anthropicMessage('truncated', 'max_tokens', [{ type: 'tool_use', id: 'call', name: 'write_file', input: {}, caller: { type: 'direct' } }]);

    anthropicService.createToolMessageStream.returns(streamFixture([
      { type: 'message_start', message: { ...final, content: [], stop_reason: null } },
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 'call', name: 'write_file', input: {}, caller: { type: 'direct' } }
      },
      { type: 'content_block_stop', index: 0 }, messageDelta('max_tokens'), { type: 'message_stop' },
    ], final));

    await rejects(async () => {
      for await (const event of provider.getResponseStream({ messages, model: 'anthropic/claude-sonnet-4-6', userId: 'user-1', settings: { maxTokens: 4096 } })) {
        expect(event.type).not.to.equal('message.completed');
      }
    }, error => error instanceof LLMResponseIncompleteError && error.reason === 'anthropic_tool_use_without_tool_stop');

    expect(anthropicService.createToolMessageStream.firstCall.args[4]).to.equal(4096);
    sinon.assert.notCalled(toolExecutor.execute);
  });

  it("rejects a length-limited provider response as incomplete", async () => {
    const { anthropicService, provider } = createProvider();

    anthropicService.createToolMessage.resolves({
      content: [{ type: "text", text: "Partial" }],
      stop_reason: "max_tokens",
    } as never);

    try {
      await provider.getResponse({
        messages,
        model: "anthropic/claude-haiku-4-5",
        userId: "user-1",
      });

      expect.fail("Expected an incomplete-response failure");
    } catch (error) {
      expect(error).to.be.instanceOf(LLMResponseIncompleteError);
    }
  });

  it("rejects length-limited historical summaries with valid JSON using the model output capability", async () => {
    const { anthropicService, provider } = createProvider();
    const summary = {
      objective: "Finish",
      constraints: [],
      decisions: [],
      completedWork: [],
      remainingWork: [],
      resources: []
    };

    anthropicService.countTokens.resolves(50);
    anthropicService.summarizeContext.resolves({
      content: [{ type: "text", text: JSON.stringify(summary) }],
      stop_reason: "max_tokens",
    } as never);

    const executionSession: RunExecutionSession = {
      prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
      getPreparedInput: () => [],
      authority: { runId: "run", ownerId: "user-1" },
      toolRoundBudget: new ToolRoundBudget(5),
      prepareRequest: async (_binding, input, adapter) => {
        if (!adapter) throw new Error("Expected the Anthropic context adapter");

        return adapter.compact(input, 100_000);
      },
    };
    let failure: unknown;

    try {
      await provider.getResponse({
        messages: Array.from({ length: 8 }, () => messages[1]),
        model: 'anthropic/claude-haiku-4-5',
        userId: 'user-1',
        toolExecutionContext: { userId: 'user-1', executionSession },
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(LLMResponseIncompleteError);
    expect(anthropicService.summarizeContext.firstCall.args[3]).to.equal(64_000);
    expect(anthropicService.countTokens.secondCall.args[2]).to.deep.equal([]);
    expect(anthropicService.countTokens.secondCall.args[3]).to.equal(CONTEXT_SUMMARY_INSTRUCTIONS);
    sinon.assert.notCalled(anthropicService.createToolMessage);
  });

  it("emits visible Anthropic reasoning without persisting its signature", async () => {
    const { anthropicService, provider } = createProvider();

    anthropicService.createToolMessage.resolves({
      content: [
        { type: "thinking", thinking: "I should answer briefly.", signature: "opaque-signature" },
        { type: "text", text: "Response" },
      ],
      stop_reason: "end_turn",
    } as never);

    const events = [];

    for await (const event of provider.getResponseEvents({
      messages,
      model: "anthropic/claude-haiku-4-5",
      userId: "user-1",
    })) {
      events.push(event);
    }

    expect(events.map(event => event.type)).to.deep.equal([
      "message.reasoning_text.done",
      "message.completed",
    ]);
    expect(events[0]).to.deep.include({ text: "I should answer briefly." });

    const completed = events[1];

    expect(completed).to.have.property("message");

    if (!("message" in completed) || !completed.message) {
      expect.fail("Expected a completed Anthropic message");
    }

    expect(completed.message.content).to.deep.equal([
      {
        type: "reasoning_text",
        contentItemId: "gaia_reasoning_1",
        text: "I should answer briefly.",
      },
      { type: "text", contentItemId: "gaia_text_1", text: "Response" },
    ]);
    expect(JSON.stringify(events)).not.to.include("opaque-signature");
  });

  it("emits and persists completed Anthropic tool invocations with final text", async () => {
    const { anthropicService, toolExecutor, toolInvocationService, provider } = createProvider();

    toolExecutor.execute.resolves({ temperature: 74.8 });

    const started = {
      type: "tool_invocation" as const,
      toolInvocationId: "invocation-weather",
      contentItemId: "content-weather",
      toolId: "weather",
      functionName: "get_current_weather",
      status: "started" as const,
    };
    const completed = { ...started, status: "completed" as const };

    (toolInvocationService.recordProviderToolInvocation as sinon.SinonStub).resolves(started);
    (toolInvocationService.updateProviderToolInvocation as sinon.SinonStub).resolves(completed);
    anthropicService.createToolMessage.onCall(0).resolves({
      id: "response-1",
      content: [
        { type: "thinking", thinking: "I should check the weather.", signature: "opaque-signature" },
        {
          type: "tool_use",
          id: "call-weather",
          name: "get_current_weather",
          input: { location: "Monroe, MI" },
          caller: { type: "direct" },
        },
      ],
      stop_reason: "tool_use",
    } as never);
    anthropicService.createToolMessage.onCall(1).resolves({
      id: "response-2",
      content: [{ type: "text", text: "It is 74.8 F." }],
      stop_reason: "end_turn",
    } as never);

    const events = [];

    for await (const event of provider.getResponseEvents({
      messages,
      runId: "run-1",
      model: "anthropic/claude-sonnet-4-6",
      userId: "user-1",
      tools: [{ name: "weather" }],
      settings: { maxTokens: 4096 },
    })) {
      events.push(event);
    }

    expect(events.map(event => event.type)).to.deep.equal([
      "message.reasoning_text.done",
      "message.tool_invocation.updated",
      "message.tool_invocation.updated",
      "message.completed",
    ]);
    expect(events[1]).to.deep.include({ toolInvocation: started });
    expect(events[2]).to.deep.include({ toolInvocation: completed });

    const terminal = events[3];

    if (!("message" in terminal) || !terminal.message) {
      expect.fail("Expected a completed Anthropic tool message");
    }

    expect(terminal.message.content).to.deep.equal([
      {
        type: "reasoning_text",
        contentItemId: "gaia_reasoning_1",
        text: "I should check the weather.",
      },
      completed,
      { type: "text", contentItemId: "gaia_text_1", text: "It is 74.8 F." },
    ]);
    expect(JSON.stringify(events)).not.to.include("opaque-signature");
    expect(anthropicService.createToolMessage.getCalls().map(call => call.args[4])).to.deep.equal([4096, 4096]);
  });

  it("parks approval-required tools without executing them", async () => {
    const checkpoint = {
      id: "checkpoint-1",
      runId: "run-1",
      provider: "anthropic_messages",
      toolCalls: [
        {
          providerCallId: "call-calculator",
          toolName: "approval_required_calculator",
          toolArguments: { a: 1, b: 2 },
          toolArgumentsHash: "hash",
          approvalRequired: true,
          approvalStatus: "pending",
          executionStatus: "pending",
        }
      ],
    };
    const runApprovalService = {
      evaluateToolCallBatch: sandbox.stub().resolves({
        kind: "approval_required",
        approvalRequest: {
          id: "approval-1",
          summary: "Approve calculator",
          createdAt: new Date(),
          gatedToolCalls: [
            {
              providerCallId: "call-calculator",
              toolName: "approval_required_calculator",
              toolArgumentsHash: "hash",
              summary: "Approve calculator",
            }
          ],
        },
        checkpoint,
      }),
      hashToolArguments: sandbox.stub().returns("hash"),
      buildCompletedToolCalls: sandbox.stub().returns([]),
    };
    const { anthropicService, toolExecutor, toolInvocationService, provider } = createProvider({
      runApprovalService,
      continuationProtector: {},
    });
    const started = {
      type: "tool_invocation" as const,
      toolInvocationId: "invocation-calculator",
      toolId: "approval_demo",
      functionName: "approval_required_calculator",
      status: "started" as const,
    };

    (toolInvocationService.recordProviderToolInvocation as sinon.SinonStub).resolves(started);
    (toolInvocationService.updateProviderToolInvocation as sinon.SinonStub).resolves({
      ...started,
      status: "requires_approval",
    });
    anthropicService.createToolMessage.resolves({
      id: "response-approval",
      content: [
        {
          type: "tool_use",
          id: "call-calculator",
          name: "approval_required_calculator",
          input: { a: 1, b: 2 },
          caller: { type: "direct" },
        }
      ],
      stop_reason: "tool_use",
    } as never);

    const events = [];

    for await (const event of provider.getResponseEvents({
      messages,
      runId: "run-1",
      model: "anthropic/claude-sonnet-4-6",
      userId: "user-1",
      tools: [{ name: "approval_demo" }],
    })) {
      events.push(event);
    }

    expect(events.map(event => event.type)).to.deep.equal([
      "message.tool_invocation.updated",
      "message.tool_invocation.updated",
      "approval.required",
    ]);
    sinon.assert.notCalled(toolExecutor.execute);
    expect(runApprovalService.evaluateToolCallBatch.firstCall.args[0].continuationProtection).to.deep.equal({
      transport: "direct",
      model: "anthropic/claude-sonnet-4-6",
    });
  });

  it("streams reasoning, text, and tool lifecycle events with one canonical terminal message", async () => {
    const { anthropicService, toolExecutor, toolInvocationService, provider } = createProvider();

    toolExecutor.execute.resolves({ temperature: 74.8 });

    const started = {
      type: "tool_invocation" as const,
      toolInvocationId: "invocation-weather",
      contentItemId: "content-weather",
      toolId: "weather",
      functionName: "get_current_weather",
      status: "started" as const,
    };
    const completed = { ...started, status: "completed" as const };

    (toolInvocationService.recordProviderToolInvocation as sinon.SinonStub).resolves(started);
    (toolInvocationService.updateProviderToolInvocation as sinon.SinonStub).resolves(completed);

    const toolResponse = anthropicMessage("message-tool", "tool_use", [
      { type: "thinking", thinking: "Check first.", signature: "opaque-signature" },
      { type: "text", text: "I will check. ", citations: null },
      {
        type: "tool_use",
        id: "call-weather",
        name: "get_current_weather",
        input: { location: "Monroe, MI" },
        caller: { type: "direct" },
      },
    ]);
    const finalResponse = anthropicMessage("message-final", "end_turn", [
      { type: "text", text: "It is 74.8 F.", citations: null },
    ]);

    anthropicService.createToolMessageStream.onCall(0).returns(streamFixture([
      { type: "message_start", message: { ...toolResponse, content: [], stop_reason: null } },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "", signature: "" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "Check first." },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "signature_delta", signature: "opaque-signature" },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "content_block_start",
        index: 1,
        content_block: { type: "text", text: "", citations: null },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "text_delta", text: "I will check. " },
      },
      { type: "content_block_stop", index: 1 },
      {
        type: "content_block_start",
        index: 2,
        content_block: {
          type: "tool_use",
          id: "call-weather",
          name: "get_current_weather",
          input: {},
          caller: { type: "direct" },
        },
      },
      { type: "content_block_stop", index: 2 },
      messageDelta("tool_use"),
      { type: "message_stop" },
    ], toolResponse));
    anthropicService.createToolMessageStream.onCall(1).returns(streamFixture([
      { type: "message_start", message: { ...finalResponse, content: [], stop_reason: null } },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "", citations: null },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "It is 74.8 F." },
      },
      { type: "content_block_stop", index: 0 },
      messageDelta("end_turn"),
      { type: "message_stop" },
    ], finalResponse));

    const events = [];

    for await (const event of provider.getResponseStream({
      messages,
      runId: "run-1",
      model: "anthropic/claude-sonnet-4-6",
      userId: "user-1",
      conversationId: "conversation-1",
      tools: [{ name: "weather" }],
      assistantContentPrefix: [
        {
          type: "intermediate_text",
          contentItemId: "gaia_text_1",
          text: "Recovered pre-approval text.",
        }
      ],
    })) {
      events.push(event);
    }

    expect(events.map(event => event.type)).to.deep.equal([
      "message.reasoning_text.delta",
      "message.reasoning_text.done",
      "message.delta",
      "tool_call",
      "message.tool_invocation.updated",
      "message.tool_invocation.updated",
      "message.delta",
      "message.delta",
      "message.completed",
    ]);
    expect(events.map(event => event.sequence_number)).to.deep.equal([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(events.flatMap(event => event.type === "message.delta" && "delta" in event ? [event.delta] : []))
      .to.deep.equal(["I will check. ", "\n\n", "It is 74.8 F."]);

    const terminal = events.at(-1);

    if (!terminal || !("message" in terminal) || !terminal.message) {
      expect.fail("Expected a completed streamed Anthropic message");
    }

    expect(terminal.message).to.deep.include({
      role: "assistant",
      conversationId: "conversation-1",
    });
    expect(terminal.message.content).to.deep.equal([
      {
        type: "intermediate_text",
        contentItemId: "gaia_text_1",
        text: "Recovered pre-approval text.",
      },
      {
        type: "reasoning_text",
        contentItemId: "anthropic_message-tool_reasoning_0",
        text: "Check first.",
      },
      completed,
      { type: "text", contentItemId: "gaia_text_2", text: "I will check. \n\nIt is 74.8 F." },
    ]);
    expect(JSON.stringify(events)).not.to.include("opaque-signature");
  });
});

function thinkingOnlyTransportResponse(native: Anthropic.Messages.Message, streaming: boolean): Response {
  if (!streaming) return new Response(JSON.stringify(native), { headers: { 'content-type': 'application/json' } });

  const terminal = messageDelta('max_tokens');

  if (terminal.type !== 'message_delta') throw new Error('Expected a terminal message delta fixture.');

  const usage = { ...terminal.usage, output_tokens: 4096, output_tokens_details: { thinking_tokens: 4096 } };
  const events = [
    { type: 'message_start', message: { ...native, content: [], stop_reason: null } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Private bounded audit reasoning.' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'private-signature' } },
    { type: 'content_block_stop', index: 0 },
    { ...terminal, usage },
    { type: 'message_stop' },
  ];

  return eventStreamResponse(events);
}

function textStreamResponse(model: string, reason: Anthropic.Messages.StopReason, texts: string[]): Response {
  return eventStreamResponse([
    { type: 'message_start', message: { ...anthropicMessage('response', reason, []), model, stop_reason: null } },
    ...texts.flatMap((text, index) => [
      { type: 'content_block_start', index, content_block: { type: 'text', text: '', citations: null } },
      { type: 'content_block_delta', index, delta: { type: 'text_delta', text } },
      { type: 'content_block_stop', index },
    ]),
    messageDelta(reason), { type: 'message_stop' },
  ]);
}

function eventStreamResponse<T extends { type: string }>(events: readonly T[]): Response {
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } });
}

function streamFixture(
  events: readonly Anthropic.Messages.MessageStreamEvent[],
  finalMessage: Anthropic.Messages.Message,
): AnthropicMessageStream {
  return {
    currentMessage: finalMessage,
    abort() {},
    async finalMessage() {
      return finalMessage;
    },
    async *[Symbol.asyncIterator]() {
      yield* events;
    },
  };
}

function messageDelta(
  stopReason: Anthropic.Messages.StopReason,
  outputTokens = 1,
): Anthropic.Messages.MessageStreamEvent {
  return {
    type: "message_delta",
    delta: {
      container: null,
      stop_details: null,
      stop_reason: stopReason,
      stop_sequence: null,
    },
    usage: {
      cache_creation_input_tokens: null,
      cache_read_input_tokens: null,
      input_tokens: null,
      output_tokens: outputTokens,
      output_tokens_details: null,
      server_tool_use: null,
    },
  };
}

function anthropicMessage(
  id: string,
  stopReason: Anthropic.Messages.StopReason,
  content: Anthropic.Messages.ContentBlock[],
): Anthropic.Messages.Message {
  return {
    id,
    container: null,
    content,
    model: "claude-sonnet-4-6",
    role: "assistant",
    stop_details: null,
    stop_reason: stopReason,
    stop_sequence: null,
    type: "message",
    diagnostics: null,
    usage: {
      cache_creation: null,
      cache_creation_input_tokens: null,
      cache_read_input_tokens: null,
      inference_geo: null,
      input_tokens: 1,
      output_tokens: 1,
      output_tokens_details: null,
      server_tool_use: null,
      service_tier: "standard",
      speed: null,
    },
  };
}
