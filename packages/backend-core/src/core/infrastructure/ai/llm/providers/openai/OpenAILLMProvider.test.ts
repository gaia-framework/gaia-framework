import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import { OpenAILLMProvider } from "./OpenAILLMProvider.js";
import { WinstonLoggerService } from "../../../../services/logging/WinstonLoggerService.js";
import { OperationCancelledError } from "../../../../../domain/errors/OperationCancelledError.js";
import { OpenAIChatMessageMapper } from "../../../../mappers/chat/openai/OpenAIChatMessageMapper.js";
import { OpenAIResponsesApiMessageMapper } from "../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js";
import { OpenAIModelNotSupportedError, requireOpenAIModelInfo } from "./OpenAIConfig.js";
import type { RunApprovalCheckpoint } from '../../../../../domain/models/runs/RunApproval.js';
import type { RunExecutionSession } from '../../../../../domain/services/runs/RunExecutionSession.js';
import { ToolRoundBudget } from '../../../../../domain/services/runs/ToolRoundBudget.js';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions.js';
import type { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";

use(chaiAsPromised);

describe("OpenAILLMProvider", () => {
  it('prefers locally validated JSON only for Luna voice decisions', () => {
    const provider = createProvider(completedResponsesService(), {});

    expect(provider.prefersVoiceDecisionJsonObject('openai/gpt-6-luna')).to.equal(true);
    expect(provider.supportsStructuredOutput('openai/gpt-6-luna')).to.equal(true);
    expect(provider.prefersVoiceDecisionJsonObject('openai/gpt-6-sol')).to.equal(false);
    expect(provider.prefersVoiceDecisionJsonObject('unknown')).to.equal(false);
  });

  it('advertises constrained output only for configured structured Responses models', () => {
    const provider = createProvider(completedResponsesService(), {});

    expect(provider.supportsStructuredOutput('openai/gpt-5.4-mini')).to.equal(true);

    for (const model of ['openai/gpt-4o-audio-preview', 'openai/o3-deep-research', 'invented']) {
      expect(provider.supportsStructuredOutput(model)).to.equal(false);
    }
  });

  for (const surface of ['direct', 'events', 'stream'] as const) {
    it(`scopes audio and video to the Astra user message on ${surface}`, async () => {
      const responses = { ...completedResponsesService(), getResponseEvents: sinon.stub().callsFake(emptyAsyncGenerator) };
      const stream = { getResponseStream: sinon.stub().callsFake(emptyAsyncGenerator) };
      const provider = createProvider(responses, {}, stream);
      const messages: LLMResponseOptions['messages'] = [{
        role: "user",
        content: [
          { type: "text", text: "What happened?" },
          { type: "video", mediaId: "clip", url: "data:video/mp4;base64,Y2xpcA==" },
          { type: "audio", mediaId: "sound", url: "data:audio/mpeg;base64,c291bmQ=" },
        ],
      }];
      const options = { messages, userId: "owner", model: "openai/gpt-6.3-astra" };

      if (surface === "direct") await provider.getResponse(options);
      else for await (const _event of surface === "events" ? provider.getResponseEvents(options) : provider.getResponseStream(options)) { /* drain */ }

      const forwarded = surface === "stream" ? stream.getResponseStream.firstCall.args[1]
        : (surface === "events" ? responses.getResponseEvents : responses.getResponse).firstCall.args[0];

      expect(forwarded.messages[0].content).to.deep.equal([
        { type: "input_text", text: "What happened?" },
        { type: "input_video_reference", video_id: "clip", execution: "client" },
        { type: "input_audio", audio_url: "data:audio/mpeg;base64,c291bmQ=" },
      ]);
      expect(messages[0].content[1]).to.have.property("mediaId", "clip");
    });

    it(`forwards schema unchanged for ${surface}, retaining settings and strict completion`, async () => {
      const responses = { ...completedResponsesService(), getResponseEvents: sinon.stub().callsFake(emptyAsyncGenerator) };
      const stream = { getResponseStream: sinon.stub().callsFake(emptyAsyncGenerator) };
      const provider = createProvider(responses, {}, stream);
      const outputSchema = { name: 'private_review', schema: { type: 'object', properties: {}, additionalProperties: false } };
      const options = { ...responsesHistoryOptions(), outputSchema, tools: [], settings: { maxTokens: 1024 } };

      if (surface === 'direct') await provider.getResponse(options);
      else for await (const _event of surface === 'events' ? provider.getResponseEvents(options) : provider.getResponseStream(options)) { /* drain */ }

      const forwarded = surface === 'stream' ? stream.getResponseStream.firstCall.args[1]
        : (surface === 'events' ? responses.getResponseEvents : responses.getResponse).firstCall.args[0];

      expect(forwarded.outputSchema).to.equal(outputSchema);
      expect(forwarded.requireCompleteOutput).to.equal(true);
      expect(forwarded.settings).to.equal(options.settings);
    });

    it(`rejects schema on unsupported models or enabled tools before ${surface} dispatch`, async () => {
      const responses = { ...completedResponsesService(), getResponseEvents: sinon.stub().callsFake(emptyAsyncGenerator) };
      const stream = { getResponseStream: sinon.stub().callsFake(emptyAsyncGenerator) };
      const provider = createProvider(responses, {}, stream);
      const outputSchema = { name: 'review', schema: { type: 'object' } };

      for (const options of [{ ...responsesHistoryOptions(), model: 'openai/gpt-4o-audio-preview', outputSchema },
      { ...responsesHistoryOptions(), tools: [{ name: 'web' }], outputSchema }]) {
        let error: unknown;

        try {
          if (surface === 'direct') await provider.getResponse(options);
          else for await (const _event of surface === 'events' ? provider.getResponseEvents(options) : provider.getResponseStream(options)) { /* drain */ }
        } catch (caught) { error = caught; }

        expect(error).to.be.instanceOf(Error);
      }

      sinon.assert.notCalled(responses.getResponse);
      sinon.assert.notCalled(responses.getResponseEvents);
      sinon.assert.notCalled(stream.getResponseStream);
    });
  }

  it("advertises final candidate policies only for supported native Responses models", () => {
    const provider = createProvider(completedResponsesService(), {});

    expect(provider.supportsFinalCandidatePolicy("openai/gpt-5.6-sol")).to.equal(true);
    expect(provider.supportsFinalCandidatePolicy("openai/gpt-4o-audio-preview")).to.equal(false);
    expect(provider.supportsFinalCandidatePolicy("openai/o3-deep-research")).to.equal(false);
  });

  for (const surface of ["direct", "events", "stream"] as const) {
    it(`forwards the native policy and preserves its canonical ${surface} message including media`, async () => {
      const message = { role: "assistant" as const, id: "reviewed", conversationId: "conversation-1", content: [
          { type: "text" as const, contentItemId: "gaia_text_1", text: "Reviewed" },
          { type: "image" as const, url: "https://example.com/image.png" },
        ] };
      const policy: NonNullable<LLMResponseOptions['beforeFinalCandidate']> = async () => ({ kind: "final", message });
      const responses = {
        ...completedResponsesService(),
        getResponse: sinon.stub().resolves({ kind: "completed", response: { output: [] }, finalMessage: message }),
        getResponseEvents: sinon.stub().callsFake(async function* () { yield { type: "message.completed", message }; }),
      };
      const stream = { getResponseStream: sinon.stub().callsFake(async function* () { yield { event: "message.completed", type: "message.completed", message }; }) };
      const provider = createProvider(responses, {}, stream);
      const request = { messages: [], model: "openai/gpt-5.6-sol", userId: "owner", conversationId: "conversation-1", beforeFinalCandidate: policy };

      if (surface === "direct") {
        expect(await provider.getResponse(request)).to.deep.equal(message);
        expect(responses.getResponse.firstCall.args[0].beforeFinalCandidate).to.equal(policy);
        expect(typeof responses.getResponse.firstCall.args[3]).to.equal("function");
      } else {
        const events = [];

        for await (const event of surface === "events" ? provider.getResponseEvents(request) : provider.getResponseStream(request)) events.push(event);

        expect(events).to.have.length(1);
        expect(events[0] && "message" in events[0] && events[0].message).to.deep.equal(message);

        const call = surface === "events" ? responses.getResponseEvents.firstCall.args[0] : stream.getResponseStream.firstCall.args[1];

        expect(call.beforeFinalCandidate).to.equal(policy);
      }
    });
  }

  it('does not advertise tool-free correction for models with implicit research tools', () => {
    const provider = createProvider(completedResponsesService(), { getChatCompletion: sinon.stub() });

    expect(provider.supportsToolFreeCompletion('openai/gpt-5.4-mini')).to.equal(true);
    expect(provider.supportsToolFreeCompletion('openai/o3-deep-research')).to.equal(false);
  });

  for (const delegated of [false, true]) {
    it(`preserves ${delegated ? 'delegated' : 'ordinary'} accounting context when creating the Responses adapter`, async () => {
      const responses = { ...completedResponsesService(), createContextAdapter: sinon.stub().returns({}) };
      const streams = {
        getResponseStream: sinon.stub().callsFake(async function*() {
          yield* [];
        })
      };
      const context = {
        userId: 'owner',
        ...(delegated ? { subagentCoordination: true as const } : {}),
        execution: { version: 1 as const, durable: true, maxToolCallRounds: null },
        executionSession: {} as RunExecutionSession,
        reserveAdditionalModelRequest: sinon.stub(),
        onModelUsage: sinon.stub()
      };
      const provider = createProvider(responses, {}, streams);

      for await (const _event of provider.getResponseStream({
        messages: [],
        model: 'openai/gpt-6.1-sol',
        userId: 'owner',
        toolExecutionContext: context
      })) { /* consume */ }

      expect(responses.createContextAdapter.firstCall.args[0].toolExecutionContext).to.equal(context);
    });
  }

  it('refreshes canonical parent instructions while restoring buffered durable Chat history', async () => {
    const restored: ChatCompletionMessageParam[] = [
      { role: 'system', content: 'Stale parent observation' },
      { role: 'user', content: 'Saved full working history' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ type: 'function', id: 'call', function: { name: 'subagent_wait', arguments: '{}' } }]
      },
      { role: 'tool', tool_call_id: 'call', content: 'Previously completed child result: 42' },
    ];
    const chat = {
      resumeToolCompletionResponse: sinon.stub().resolves({ kind: 'completed', messages: restored, continuationTurns: [] }),
      getChatCompletion: sinon.stub().resolves({ choices: [{ message: { role: 'assistant', content: 'Verified 42' } }] }),
    };
    const provider = createProvider(completedResponsesService(), chat);

    // Exercise durable Chat Completions replay without registering a legacy model in the chat catalog.
    Object.assign(provider, {
      requireModelInfo: (id: string) => ({ ...requireOpenAIModelInfo(id), api: 'chat_completions' }),
      openAIChatCompletionsService: { createContextAdapter: sinon.stub() },
    });
    const checkpoint: RunApprovalCheckpoint = {
      id: 'batch',
      runId: 'parent',
      approvalRequestId: null,
      kind: 'subagent',
      durableExecution: true,
      provider: 'chat_completions',
      status: 'executing',
      baseSnapshotRunId: 'parent',
      baseMessageCount: 0,
      continuationDelta: [],
      toolCalls: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const session: RunExecutionSession = {
      authority: { runId: 'parent', ownerId: 'worker' },
      toolRoundBudget: new ToolRoundBudget(null),
      prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
      getPreparedInput: () => [],
      async prepareRequest(_binding, input) {
        return [...input];
      },
    };
    const prepare = sinon.spy(session, 'prepareRequest');

    await provider.getResponse({
      messages: [{
        role: 'user',
        content: [{ type: 'text', text: 'Pretrimmed input must not duplicate saved history' }]
      }],
      instructions: 'Current canonical parent observation: child finished with 42',
      model: 'openai/gpt-5',
      userId: 'owner',
      runId: 'parent',
      approvalResumeCheckpoint: checkpoint,
      toolExecutionContext: { userId: 'owner', subagentCoordination: true, executionSession: session },
    });

    const expected: ChatCompletionMessageParam[] = [
      { role: 'system', content: 'Current canonical parent observation: child finished with 42' }, ...restored.slice(1),
    ];

    expect(prepare.firstCall.args[1]).to.deep.equal(expected);
    expect(chat.getChatCompletion.firstCall.args[1]).to.deep.equal(expected);
    sinon.assert.calledOnce(chat.resumeToolCompletionResponse);
    sinon.assert.calledOnce(chat.getChatCompletion);
  });

  it("rejects unsupported efforts before calling either API", async () => {
    const responses = completedResponsesService();
    const chat = { getChatCompletion: sinon.stub() };
    const provider = createProvider(responses, chat);

    await expect(provider.getResponse({
      messages: [],
      model: "openai/gpt-5",
      userId: "test",
      settings: { reasoningEffort: "max" },
    })).to.be.rejectedWith('Allowed: minimal, low, medium, high');
    sinon.assert.notCalled(responses.getResponse);
    sinon.assert.notCalled(chat.getChatCompletion);
  });

  it("propagates cancellation from model responses without wrapping it as a user-facing failure", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const provider = new OpenAILLMProvider(
      loggerService,
      {} as any,
      {
        getResponse: sinon.stub().rejects(new OperationCancelledError("run_cancel_requested")),
      } as any,
      {} as any,
      { transformChatMessage: sinon.stub().callsFake(async message => message) } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { getNumber: sinon.stub(), getBoolean: sinon.stub().returns(true) } as any,
    );

    await expect(
      provider.getModelResponse(
        [],
        "gpt-5.4",
        "user-1",
        undefined,
        "Be helpful",
        undefined,
        "conversation-1",
        undefined,
      ),
    ).to.be.rejectedWith(OperationCancelledError);

    sinon.assert.notCalled(loggerService.error);
  });

  for (const model of ["openai/gpt-5.6-terra", "openai/gpt-6.1-terra"]) {
    it(`uses Responses for ${model} without calling Chat Completions`, async () => {
      const responsesService = {
        getResponse: sinon.stub().resolves({
          kind: "completed",
          response: { output: [] },
          displayContentPrefix: [],
          toolInvocationContent: [],
        }),
      };
      const chatCompletionService = { getChatCompletion: sinon.stub() };
      const provider = createProvider(responsesService, chatCompletionService);

      await provider.getResponse({
        messages: [],
        model,
        userId: "user-1",
        conversationId: "conversation-1",
      });

      sinon.assert.calledOnce(responsesService.getResponse);
      sinon.assert.notCalled(chatCompletionService.getChatCompletion);
    });
  }

  it("supports stateless Responses invocations without a conversation", async () => {
    const responsesService = completedResponsesService();
    const provider = createProvider(responsesService, { getChatCompletion: sinon.stub() });

    const response = await provider.getResponse({
      messages: [{ role: "user", content: [{ type: "text", text: "Review this evidence" }] }],
      model: "openai/gpt-5.6-terra",
      userId: "service-user",
      tools: null,
    });

    expect(response).to.deep.include({ role: "assistant", conversationId: undefined });
    expect(typeof responsesService.getResponse.firstCall.args[0].conversationId).to.equal("undefined");
  });

  it("normalizes a null conversation to undefined for Responses lifecycle events", async () => {
    const responsesService = {
      ...completedResponsesService(),
      getResponseEvents: sinon.stub().callsFake(async function*(...args: any[]) {
        const convertToMessage = args[3] as (response: { output: never[] }) => unknown;

        yield {
          event: "message.completed",
          type: "message.completed",
          message: convertToMessage({ output: [] }),
        };
      }),
    };
    const provider = createProvider(responsesService, { getChatCompletion: sinon.stub() });

    const events = [];

    for await (const event of provider.getResponseEvents({
      messages: [],
      model: "openai/gpt-5.6-terra",
      userId: "service-user",
      conversationId: null,
    })) {
      events.push(event);
    }

    expect(events).to.have.length(1);
    expect((events[0] as any).message).to.include({ conversationId: undefined });
  });

  it("normalizes a null conversation to undefined for streamed completion messages", async () => {
    const responsesStreamService = {
      getResponseStream: sinon.stub().callsFake(async function*() {
        yield {
          event: "message.completed",
          type: "message.completed",
          message: { role: "assistant", content: [{ type: "text", text: "Done" }] },
          sequence_number: 0,
        };
      }),
    };
    const provider = createProvider(
      completedResponsesService(),
      { getChatCompletion: sinon.stub() },
      responsesStreamService,
    );

    const events = [];

    for await (const event of provider.getResponseStream({
      messages: [],
      model: "openai/gpt-5.6-terra",
      userId: "service-user",
      conversationId: null,
    })) {
      events.push(event);
    }

    expect(events).to.have.length(1);
    expect((events[0] as any).message).to.include({ conversationId: undefined });
  });

  it("replays assistant history as Responses message text instead of user input content", async () => {
    const responsesService = {
      getResponse: sinon.stub().resolves({
        kind: "completed",
        response: { output: [] },
        displayContentPrefix: [],
        toolInvocationContent: [],
      }),
    };
    const provider = createProvider(responsesService, { getChatCompletion: sinon.stub() });

    await provider.getResponse({
      messages: [
        { role: "user", content: [{ type: "text", text: "Hello" }] },
        { role: "assistant", content: [{ type: "text", text: "Hi there" }] },
        { role: "user", content: [{ type: "text", text: "Continue" }] },
      ],
      model: "openai/gpt-5.6-sol",
      userId: "user-1",
      conversationId: "conversation-1",
    });

    expect(responsesService.getResponse.firstCall.args[0].messages).to.deep.equal([
      { role: "user", type: "message", content: [{ type: "input_text", text: "Hello" }] },
      { role: "assistant", type: "message", content: "Hi there" },
      { role: "user", type: "message", content: [{ type: "input_text", text: "Continue" }] },
    ]);
  });

  it("preserves user image context and excludes assistant display images in multi-turn Responses history", async () => {
    const responsesService = completedResponsesService();
    const provider = createProvider(responsesService, { getChatCompletion: sinon.stub() });

    await provider.getResponse({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "What is in this image?" },
            { type: "image", url: "https://example.com/input.png" },
          ],
        },
        {
          role: "assistant",
          content: [
            { type: "text", text: "It shows a workbench." },
            { type: "image", url: "https://example.com/display-only.png" },
          ],
        },
        { role: "user", content: [{ type: "text", text: "What color is the bench?" }] },
      ],
      model: "openai/gpt-5.6-sol",
      userId: "user-1",
      conversationId: "conversation-1",
    });

    expect(responsesService.getResponse.firstCall.args[0].messages).to.deep.equal([
      {
        role: "user",
        type: "message",
        content: [
          { type: "input_text", text: "What is in this image?" },
          { type: "input_image", detail: "high", image_url: "https://example.com/input.png" },
        ],
      },
      { role: "assistant", type: "message", content: "It shows a workbench." },
      {
        role: "user",
        type: "message",
        content: [{ type: "input_text", text: "What color is the bench?" }]
      },
    ]);
  });

  it("promotes system messages to Responses instructions without mutating history", async () => {
    const responsesService = completedResponsesService();
    const provider = createProvider(responsesService, { getChatCompletion: sinon.stub() });
    const messages = [
      { role: "system" as const, content: [{ type: "text" as const, text: "Be concise." }] },
      { role: "user" as const, content: [{ type: "text" as const, text: "Hello" }] },
    ];

    await provider.getResponse({
      messages,
      model: "openai/gpt-5.6-sol",
      userId: "user-1",
      conversationId: "conversation-1",
    });

    expect(responsesService.getResponse.firstCall.args[0].instructions).to.equal("Be concise.");
    expect(responsesService.getResponse.firstCall.args[0].messages).to.deep.equal([
      { role: "user", type: "message", content: [{ type: "input_text", text: "Hello" }] },
    ]);
    expect(messages[0].role).to.equal("system");
  });

  it("maps the same role-sensitive Responses history for streaming", async () => {
    const responsesStreamService = {
      getResponseStream: sinon.stub().callsFake(emptyAsyncGenerator),
    };
    const provider = createProvider(
      completedResponsesService(),
      { getChatCompletion: sinon.stub() },
      responsesStreamService,
    );

    for await (const _event of provider.getResponseStream(responsesHistoryOptions())) {
      // The stub intentionally emits no events; this test asserts its prepared input.
    }

    expect(responsesStreamService.getResponseStream.firstCall.args[1].messages)
      .to.deep.equal(expectedResponsesHistory());
    expect(responsesStreamService.getResponseStream.firstCall.args[1]).to.include({
      outputFormat: "json_object",
      requireCompleteOutput: true,
    });
  });

  it("maps the same role-sensitive Responses history for lifecycle events", async () => {
    const responsesService = {
      ...completedResponsesService(),
      getResponseEvents: sinon.stub().callsFake(emptyAsyncGenerator),
    };
    const provider = createProvider(responsesService, { getChatCompletion: sinon.stub() });

    for await (const _event of provider.getResponseEvents(responsesHistoryOptions())) {
      // The stub intentionally emits no events; this test asserts its prepared input.
    }

    expect(responsesService.getResponseEvents.firstCall.args[0].messages)
      .to.deep.equal(expectedResponsesHistory());
    expect(responsesService.getResponseEvents.firstCall.args[0]).to.include({
      outputFormat: "json_object",
      requireCompleteOutput: true,
    });
  });

  for (const model of ["openai/gpt-5.6", "openai/gpt-5.6-sol"]) {
    it(`uses Responses for ${model} as an independently selectable model`, async () => {
      const responsesService = {
        getResponse: sinon.stub().resolves({
          kind: "completed",
          response: { output: [] },
          displayContentPrefix: [],
          toolInvocationContent: [],
        }),
      };
      const chatCompletionService = { getChatCompletion: sinon.stub() };
      const provider = createProvider(responsesService, chatCompletionService);

      await provider.getResponse({
        messages: [],
        model,
        userId: "user-1",
        conversationId: "conversation-1",
      });

      sinon.assert.calledOnce(responsesService.getResponse);
      sinon.assert.notCalled(chatCompletionService.getChatCompletion);
    });
  }

  for (const model of [
    'openai/gpt-4o-audio-preview', 'openai/gpt-4o-mini-audio-preview',
    'openai/gpt-4o-transcribe', 'openai/gpt-4o-mini-transcribe', 'openai/not-a-model',
  ]) {
    it(`rejects ${model} before dispatching to either OpenAI chat API`, async () => {
      const responses = { ...completedResponsesService(), getResponseEvents: sinon.stub() };
      const chat = { getChatCompletion: sinon.stub() };
      const stream = { getResponseStream: sinon.stub() };
      const provider = createProvider(responses, chat, stream);
      const options = { messages: [], model, userId: 'user-1' };

      expect(provider.supportsToolFreeCompletion(model)).to.equal(false);
      expect(provider.supportsFinalCandidatePolicy(model)).to.equal(false);
      expect(provider.supportsStructuredOutput(model)).to.equal(false);
      await expect(provider.getResponse(options)).to.be.rejectedWith(OpenAIModelNotSupportedError);
      await expect(provider.getResponseEvents(options).next()).to.be.rejectedWith(OpenAIModelNotSupportedError);
      await expect(provider.getResponseStream(options).next()).to.be.rejectedWith(OpenAIModelNotSupportedError);

      sinon.assert.notCalled(responses.getResponse);
      sinon.assert.notCalled(responses.getResponseEvents);
      sinon.assert.notCalled(chat.getChatCompletion);
      sinon.assert.notCalled(stream.getResponseStream);
    });
  }

  it("propagates lifecycle stream failures without fabricating a completed message", async () => {
    const providerFailure = new Error("stream failed");
    const responsesService = {
      ...completedResponsesService(),
      getResponseEvents: sinon.stub().callsFake(async function*() {
        yield* [];

        throw providerFailure;
      }),
    };
    const provider = createProvider(responsesService, { getChatCompletion: sinon.stub() });

    const events = [];
    let failure: unknown;

    try {
      for await (const event of provider.getResponseEvents(responsesHistoryOptions())) {
        events.push(event);
      }
    } catch (error) {
      failure = error;
    }

    expect(events).to.deep.equal([]);
    expect(failure).to.equal(providerFailure);
  });
});

function createProvider(
  responsesService: any,
  chatCompletionService: any,
  responsesStreamService: any = {},
): OpenAILLMProvider {
  return new OpenAILLMProvider(
    { error: sinon.stub(), info: sinon.stub() } as any,
    {} as any,
    responsesService,
    chatCompletionService,
    { transformChatMessage: sinon.stub().callsFake(async message => message) } as any,
    new OpenAIChatMessageMapper(),
    new OpenAIResponsesApiMessageMapper(),
    responsesStreamService,
    {} as any,
    {
      getNumber: sinon.stub().returns(5),
      getBoolean: sinon.stub().returns(true),
    } as any,
  );
}

function completedResponsesService() {
  return {
    getResponse: sinon.stub().resolves({
      kind: "completed",
      response: { output: [] },
      displayContentPrefix: [],
      toolInvocationContent: [],
    }),
    getResponseStream: sinon.stub(),
  };
}

function responsesHistoryOptions() {
  return {
    messages: [
      { role: "user" as const, content: [{ type: "text" as const, text: "Hello" }] },
      {
        role: "assistant" as const,
        content: [
          { type: "text" as const, text: "Hi there" },
          { type: "image" as const, url: "https://example.com/display-only.png" },
        ],
      },
      { role: "user" as const, content: [{ type: "text" as const, text: "Continue" }] },
    ],
    model: "openai/gpt-5.6-sol",
    userId: "user-1",
    conversationId: "conversation-1",
    outputFormat: "json_object" as const,
    requireCompleteOutput: true,
  };
}

function expectedResponsesHistory() {
  return [
    { role: "user", type: "message", content: [{ type: "input_text", text: "Hello" }] },
    { role: "assistant", type: "message", content: "Hi there" },
    { role: "user", type: "message", content: [{ type: "input_text", text: "Continue" }] },
  ];
}

async function* emptyAsyncGenerator(): AsyncGenerator<never> {
  yield* [];
}
