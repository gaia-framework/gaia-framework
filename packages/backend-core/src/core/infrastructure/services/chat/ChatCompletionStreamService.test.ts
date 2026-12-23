import { expect } from "chai";
import sinon from "sinon";
import { LLMResponseIncompleteError } from "../../../domain/errors/LLMResponseIncompleteError.js";
import { VoiceContextSuspended } from "../../../domain/errors/VoiceContextSuspended.js";
import { SubagentWaitSuspended } from '../../../domain/errors/SubagentWaitSuspended.js';
import { SubagentBudgetAdmissionSuspended } from '../../../domain/errors/SubagentBudgetAdmissionSuspended.js';
import { OperationCancelledError } from "../../../domain/errors/OperationCancelledError.js";
import { ChatCompletionStreamService } from "./ChatCompletionStreamService.js";
import {
  createOpenAICompatibleMessageCodec,
  createOpenAICompatibleStreamDecoder,
  OpenAICompatibleChatCompletionChunk,
} from "../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";
import { TOOL_CORRECTION_INSTRUCTION } from "../../ai/tools/executors/ToolExecutionFailure.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import { RunContextManagementError } from '../../../domain/errors/RunContextManagementError.js';
import { RunRecoveryRequiredError } from '../../../domain/errors/RunRecoveryRequiredError.js';
import { RunExecutionLeaseLostError } from '../../../domain/errors/RunExecutionLeaseLostError.js';
import { ToolRoundBudget } from '../../../domain/services/runs/ToolRoundBudget.js';
import type { RunExecutionSession } from '../../../domain/services/runs/RunExecutionSession.js';
import { DefaultToolExecutor } from '../../ai/tools/executors/DefaultToolExecutor.js';
import { ToolProcessor } from '../../ai/tools/processing/ToolProcessor.js';

const testCodec = createOpenAICompatibleMessageCodec<Record<string, unknown>>();
const testDecoder = createOpenAICompatibleStreamDecoder<
  OpenAICompatibleChatCompletionChunk
>();

const toolProcessorStub = () => ({ getSchemasForTools: sinon.stub().returns([]) });

describe("ChatCompletionStreamService", () => {
  afterEach(() => sinon.restore());

  it('settles trailing usage after finish_reason even when the usage chunk has no choices', async () => {
    const service = new ChatCompletionStreamService({ execute: sinon.stub() } as never, loggerStub(), toolProcessorStub() as never);
    const onModelUsage = sinon.stub().resolves();
    const stream = (async function*(): AsyncGenerator<OpenAICompatibleChatCompletionChunk> {
      yield { choices: [{ index: 0, delta: { content: 'Answer' }, finish_reason: null }] };
      yield { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
      yield { choices: [], usage: { prompt_tokens: 41, completion_tokens: 7 } } as OpenAICompatibleChatCompletionChunk;
    })();

    await collect(service.getResponseStream(sinon.stub(), stream, [], 'model', [],
      testCodec, testDecoder, 'owner', undefined, undefined, { userId: 'owner', onModelUsage }));
    sinon.assert.calledOnceWithExactly(onModelUsage, { inputTokens: 41, outputTokens: 7, cachedInputTokens: undefined, reasoningOutputTokens: undefined });
  });

  it('keeps a delegated transport interruption classified as a stream failure', async () => {
    const service = new ChatCompletionStreamService({ execute: sinon.stub() } as never,
      loggerStub(), toolProcessorStub() as never);
    const stream = (async function*() {
      yield* [];

      throw new TypeError('terminated');
    })();
    const events = await collect(service.getResponseStream(sinon.stub(), stream, [], 'model', [],
      testCodec, testDecoder, 'owner', undefined, undefined, { userId: 'owner', subagentBudget: true }));

    expect(events).to.have.length(1);
    expect(events[0]).to.include({ type: 'error', error: 'Chat completion streaming failed' });
  });

  for (const flag of ['subagentBudget', 'subagentCoordination'] as const)
    it(`propagates revoked parent authority before a ${flag} continuation without a local abort`, async () => {
      const cancellation = new OperationCancelledError('The parent task stopped accepting work.');
      const beforeModelContinuation = sinon.stub().rejects(cancellation);
      const execute = sinon.stub().resolves({ found: true });
      const service = new ChatCompletionStreamService({ execute } as never, loggerStub(), toolProcessorStub() as never);
      const createStream = sinon.stub();
      const controller = new AbortController();
      let failure: unknown;

      try {
        await collect(service.getResponseStream(createStream, toolCallStream('lookup-call'), [], 'model', [],
          testCodec, testDecoder, 'owner', 'conversation', controller.signal,
          { userId: 'owner', runId: 'child', [flag]: true, beforeModelContinuation }));
      } catch (error) {
        failure = error;
      }

      expect(failure).to.equal(cancellation);
      expect(controller.signal.aborted).to.equal(false);
      sinon.assert.calledOnce(execute);
      sinon.assert.calledOnce(beforeModelContinuation);
      sinon.assert.notCalled(createStream);
    });

  for (const failure of [
    new SubagentWaitSuspended(['child'], 'tool_wait', undefined, 'any'),
    new SubagentBudgetAdmissionSuspended('budget_exhausted'),
    new RunContextManagementError('compaction_failed'),
    new RunContextManagementError('continuation_unavailable'),
    new RunRecoveryRequiredError(),
    new RunExecutionLeaseLostError(),
  ]) {
    it(`preserves ${failure.name}: ${failure.message} before provider I/O`, async () => {
      const executor = sinon.createStubInstance(DefaultToolExecutor);
      const processor = sinon.createStubInstance(ToolProcessor);

      processor.getSchemasForTools.returns([]);
      const service = new ChatCompletionStreamService(executor, loggerStub(), processor);
      const prepareRequest = sinon.stub().rejects(failure);
      const session: RunExecutionSession = {
        authority: { runId: 'run', ownerId: 'worker' },
        toolRoundBudget: new ToolRoundBudget(10),
        prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
        getPreparedInput: () => [],
        prepareRequest,
      };
      const createStream = sinon.stub();
      const events: unknown[] = [];
      let thrown: unknown;

      try {
        for await (const event of service.getResponseStream(createStream, null,
          [{ role: 'user', content: 'Continue saved work' }], 'model', [], testCodec, testDecoder, 'user', 'conversation',
          undefined, { userId: 'user', runId: 'run', executionSession: session }))
          events.push(event);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).to.equal(failure);
      expect(events).to.deep.equal([]);
      sinon.assert.calledOnce(prepareRequest);
      sinon.assert.notCalled(createStream);
      sinon.assert.notCalled(executor.execute);
    });
  }


  it("preserves a voice suspension through the streaming boundary", async () => {
    const suspension = new VoiceContextSuspended("task", "hold", "Which location?");
    const execute = sinon.stub().rejects(suspension);
    const service = new ChatCompletionStreamService({ execute } as any, loggerStub(), toolProcessorStub() as never);
    const createStream = sinon.stub();
    let failure: unknown;

    try {
      await collect(service.getResponseStream(createStream, toolCallStream("original-call"),
        [{ role: "user", content: "Weather?" }], "model", [], testCodec, testDecoder, "user", "conversation",
        undefined, { userId: "user", runId: "run" }));
    } catch (error) {
      failure = error;
    }

    expect(failure).to.equal(suspension);
    sinon.assert.calledOnce(execute);
    sinon.assert.notCalled(createStream);
  });

  it("preserves original history across streamed tool turns", async () => {
    const execute = sinon.stub().resolves({ temperature: 72 });
    const service = new ChatCompletionStreamService(
      { execute } as any,
      loggerStub(),
      toolProcessorStub() as never,
    );
    const trustedContext = Object.freeze({
      userId: "user-1",
      conversation: { id: "conversation-1" },
    });
    const continuationMessages: unknown[][] = [];
    const createStream = sinon.stub().callsFake(async (messages: unknown[]) => {
      continuationMessages.push(structuredClone(messages));

      return streamOf(
        { choices: [{ delta: { content: "It is 72." }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: "stop" }] },
      );
    });
    const initialMessages = [{ role: "user", content: "Weather?" }];
    const initialStream = streamOf(
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call-1",
                  type: "function",
                  function: { name: "weather", arguments: "{\"city\":\"DC\"}" },
                }
              ],
            },
            finish_reason: null,
          }
        ],
      },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    );

    const events = await collect(service.getResponseStream(
      createStream,
      initialStream,
      initialMessages,
      "ollama/gemma4:12b",
      [],
      testCodec,
      testDecoder,
      "user-1",
      "conversation-1",
      undefined,
      trustedContext,
      { requireCompleteOutput: true },
    ));

    expect(continuationMessages).to.have.length(1);
    expect(continuationMessages[0][0]).to.deep.equal(initialMessages[0]);
    expect(continuationMessages[0]).to.have.length(3);
    expect(execute.firstCall.args[0].context).to.equal(trustedContext);
    expect(events.at(-1)).to.deep.include({
      event: "message.completed",
      type: "message.completed",
    });
    expect(events.map(event => event.sequence_number)).to.deep.equal(
      events.map((_, index) => index),
    );
  });

  it("normalizes Ollama and LM Studio reasoning deltas", async () => {
    const service = new ChatCompletionStreamService(
      { execute: sinon.stub() } as any,
      loggerStub(),
      toolProcessorStub() as never,
    );
    const events = await collect(service.getResponseStream(
      sinon.stub(),
      streamOf(
        { choices: [{ delta: { reasoning: "ollama " }, finish_reason: null }] },
        { choices: [{ delta: { reasoning_content: "lmstudio" }, finish_reason: null }] },
        { choices: [{ delta: { content: "done" }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: "stop" }] },
      ),
      [],
      "lmstudio/google/gemma-4-12b",
      [],
      testCodec,
      testDecoder,
      "user-1",
      undefined,
      undefined,
      undefined,
      { requireCompleteOutput: true },
    ));

    const reasoning = events
      .filter((event) => event.type === "message.reasoning_text.delta")
      .map((event) => "delta" in event ? event.delta : "")
      .join("");

    expect(reasoning).to.equal("ollama lmstudio");

    const reasoningEvents = events.filter((event) => event.type === "message.reasoning_text.delta");

    expect(reasoningEvents).to.have.length(2);
    expect(reasoningEvents.every((event) => (
      "contentItemId" in event && event.contentItemId === "gaia_reasoning_1"
    ))).to.equal(true);

    const completed = events.find((event) => event.type === "message.completed");

    expect(completed).to.nested.include({
      "message.content.0.type": "reasoning_text",
      "message.content.0.contentItemId": "gaia_reasoning_1",
      "message.content.0.text": "ollama lmstudio",
      "message.content.1.type": "text",
      "message.content.1.contentItemId": "gaia_text_1",
      "message.content.1.text": "done",
    });
  });

  for (const failure of [{
    name: "unknown failure",
    error: new Error("private streaming failure"),
    code: "tool_execution_failed",
    message: "The tool could not be completed safely.",
  }, {
    name: "application failure",
    error: new AppError(403, "private path and token"),
    code: "tool_access_denied",
    message: "This operation is not permitted. Check the required permissions or integration access.",
  }]) {
    it(`continues streaming with a safe ${failure.name} exactly once`, async () => {
      const execute = sinon.stub().rejects(failure.error);
      const service = new ChatCompletionStreamService(
        { execute } as never,
        loggerStub(),
        toolProcessorStub() as never,
      );
      const continuationMessages: unknown[][] = [];
      const createStream = sinon.stub().callsFake(async (messages: unknown[]) => {
        continuationMessages.push(structuredClone(messages));

        return streamOf(
          { choices: [{ delta: { content: "I could not complete that safely." }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: "stop" }] },
        );
      });

      await collect(service.getResponseStream(
        createStream,
        toolCallStream("call-failed"),
        [{ role: "user", content: "Run the tool" }],
        "deepseek/deepseek-chat",
        [],
        testCodec,
        testDecoder,
        "user-1",
        undefined,
      ));

      sinon.assert.calledOnce(execute);
      expect(continuationMessages).to.have.length(1);
      expect(JSON.parse((continuationMessages[0][2] as { content: string }).content)).to.deep.equal({
        ok: false,
        error: {
          code: failure.code,
          message: failure.message,
          retryable: false,
          outcome: "unknown",
        },
      });
      expect(continuationMessages[0][3]).to.deep.equal({
        role: "user",
        content: TOOL_CORRECTION_INSTRUCTION,
      });
      expect(JSON.stringify(continuationMessages)).not.to.contain("private");
    });
  }

  it("preserves distinct reasoning identities across streamed tool turns", async () => {
    const service = new ChatCompletionStreamService(
      { execute: sinon.stub().resolves({ ok: true }) } as any,
      loggerStub(),
      toolProcessorStub() as never,
    );
    const createStream = sinon.stub().resolves(streamOf(
      { choices: [{ delta: { reasoning_content: "After the tool. " }, finish_reason: null }] },
      { choices: [{ delta: { content: "Final answer." }, finish_reason: null }] },
      { choices: [{ delta: {}, finish_reason: "stop" }] },
    ));

    const events = await collect(service.getResponseStream(
      createStream,
      streamOf(
        { choices: [{ delta: { reasoning_content: "Before the tool. " }, finish_reason: null }] },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call-1",
                    type: "function",
                    function: { name: "lookup", arguments: "{}" },
                  }
                ],
              },
              finish_reason: null,
            }
          ],
        },
        { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      ),
      [],
      "lmstudio/google/gemma-4-12b",
      [],
      testCodec,
      testDecoder,
      "user-1",
      undefined,
      undefined,
      undefined,
      { requireCompleteOutput: true },
    ));

    const reasoningEvents = events.filter((event) => event.type === "message.reasoning_text.delta");

    expect(reasoningEvents.map((event) => (
      "contentItemId" in event ? event.contentItemId : undefined
    ))).to.deep.equal(["gaia_reasoning_1", "gaia_reasoning_2"]);

    const completed = events.find((event) => event.type === "message.completed");

    expect(completed).to.nested.include({
      "message.content.0.contentItemId": "gaia_reasoning_1",
      "message.content.0.text": "Before the tool. ",
      "message.content.1.contentItemId": "gaia_reasoning_2",
      "message.content.1.text": "After the tool. ",
      "message.content.2.contentItemId": "gaia_text_1",
      "message.content.2.text": "Final answer.",
    });
  });

  it("fails required output when a stream has no terminal event", async () => {
    const service = new ChatCompletionStreamService(
      { execute: sinon.stub() } as any,
      loggerStub(),
      toolProcessorStub() as never,
    );

    await expectIncomplete(collect(service.getResponseStream(
      sinon.stub(),
      streamOf({ choices: [{ delta: { content: "partial" }, finish_reason: null }] }),
      [],
      "ollama/gemma4:12b",
      [],
      testCodec,
      testDecoder,
      "user-1",
      undefined,
      undefined,
      undefined,
      { requireCompleteOutput: true },
    )));
  });

  it("completes accepted partial output when the token budget is exhausted", async () => {
    const service = new ChatCompletionStreamService(
      { execute: sinon.stub() } as any,
      loggerStub(),
      toolProcessorStub() as never,
    );

    const events = await collect(service.getResponseStream(
      sinon.stub(),
      streamOf(
        { choices: [{ delta: { reasoning: "working" }, finish_reason: null }] },
        { choices: [{ delta: { content: "partial" }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: "length" }] },
      ),
      [],
      "ollama/gemma4:12b",
      [],
      testCodec,
      testDecoder,
      "user-1",
      undefined,
      undefined,
      undefined,
      { requireCompleteOutput: false },
    ));

    const completed = events.filter((event) => event.type === "message.completed");

    expect(completed).to.have.length(1);
    expect(completed[0]).to.deep.include({
      event: "message.completed",
      type: "message.completed",
    });
    expect(completed[0]).to.nested.include({
      "message.content.0.type": "reasoning_text",
      "message.content.0.text": "working",
      "message.content.1.type": "text",
      "message.content.1.text": "partial",
    });
  });

  it("rejects token-limited output when complete output is required", async () => {
    const service = new ChatCompletionStreamService(
      { execute: sinon.stub() } as any,
      loggerStub(),
      toolProcessorStub() as never,
    );

    await expectIncomplete(collect(service.getResponseStream(
      sinon.stub(),
      streamOf(
        { choices: [{ delta: { content: "partial" }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: "length" }] },
      ),
      [],
      "ollama/gemma4:12b",
      [],
      testCodec,
      testDecoder,
      "user-1",
      undefined,
      undefined,
      undefined,
      { requireCompleteOutput: true },
    )));
  });

  it("treats a cleanly closed aborted stream as cancellation", async () => {
    const service = new ChatCompletionStreamService(
      { execute: sinon.stub() } as any,
      loggerStub(),
      toolProcessorStub() as never,
    );
    const controller = new AbortController();

    async function* closeAfterAbort() {
      controller.abort("operator cancelled");
      yield* [];
    }

    const events = await collect(service.getResponseStream(
      sinon.stub(),
      closeAfterAbort(),
      [],
      "ollama/gemma4:12b",
      [],
      testCodec,
      testDecoder,
      "user-1",
      undefined,
      controller.signal,
      undefined,
      { requireCompleteOutput: true },
    ));

    expect(events).to.deep.equal([]);
  });

  it("logs only a sanitized error category when stream decoding fails", async () => {
    const logger = loggerStub();
    const service = new ChatCompletionStreamService(
      { execute: sinon.stub() } as any,
      logger,
      toolProcessorStub() as never,
    );
    const error = new Error("provider body must not be logged");

    error.name = "ProviderParseError";
    const events = await collect(service.getResponseStream(
      sinon.stub(),
      streamOf({ unsafe: "provider payload" }),
      [],
      "provider/model",
      [],
      testCodec,
      {
        decode: () => {
          throw error;
        }
      },
      "user-1",
      undefined,
    ));

    expect(events.at(-1)).to.deep.include({
      type: "error",
      error: "Chat completion streaming failed",
    });
    sinon.assert.calledWith(
      logger.error,
      "Chat-completion streaming failed.",
      { category: "ProviderParseError" },
    );
  });

  for (const [status, code] of [[429, 'provider_rate_limited'], [404, 'provider_request_rejected']] as const) {
    it(`retains safe HTTP ${status} after a tool batch without retrying it`, async () => {
      const logger = loggerStub();
      const execute = sinon.stub().resolves({ ok: true });
      const service = new ChatCompletionStreamService({ execute } as never, logger, toolProcessorStub() as never);
      const createStream = sinon.stub().rejects(Object.assign(new Error('private vendor payload'), { status }));
      const events = await collect(service.getResponseStream(createStream, toolCallStream('lookup'), [], 'model', [],
        testCodec, testDecoder, 'owner', undefined, undefined, { userId: 'owner', subagentCoordination: true }));
      expect(events.at(-1)).to.deep.include({ type: 'error', code });
      expect(JSON.stringify([events, logger.error.args])).not.to.include('private vendor payload');
      sinon.assert.calledOnce(createStream);
      sinon.assert.calledOnce(execute);
    });
  }

  it('reports only a bounded category when a stream rejects a generated tool call', async () => {
    const logger = loggerStub();
    const service = new ChatCompletionStreamService({ execute: sinon.stub() } as never, logger, toolProcessorStub() as never);
    const providerError = Object.assign(new Error('private message'), {
      error: { code: 'tool_use_failed', failed_generation: 'private output' },
    });
    const stream = (async function*() { yield* []; throw providerError; })();
    await collect(service.getResponseStream(sinon.stub(), stream, [], 'model', [], testCodec, testDecoder, 'owner', undefined));
    sinon.assert.calledOnceWithExactly(logger.error, 'Chat-completion streaming failed.',
      { category: 'Error', reason: 'tool_generation_failed' });
  });

  it("allows a final stream after the configured tool-call turn", async () => {
    const execute = sinon.stub().resolves({ ok: true });
    const service = new ChatCompletionStreamService(
      { execute } as any,
      loggerStub(),
      toolProcessorStub() as never,
    );
    const createStream = sinon.stub().resolves(streamOf(
      { choices: [{ delta: { content: "done" }, finish_reason: null }] },
      { choices: [{ delta: {}, finish_reason: "stop" }] },
    ));
    const events = await collect(service.getResponseStream(
      createStream,
      toolCallStream("call-1"),
      [],
      "ollama/test",
      [],
      testCodec,
      testDecoder,
      "user-1",
      undefined,
      undefined,
      undefined,
      { maximumToolCallTurns: 1, requireCompleteOutput: true },
    ));

    expect(execute.calledOnce).to.equal(true);
    expect(createStream.calledOnce).to.equal(true);
    expect(events.at(-1)).to.deep.include({ type: "message.completed" });
  });

  it("returns the full reasoning from a streamed tool turn to an opted-in provider", async () => {
    const service = new ChatCompletionStreamService(
      { execute: sinon.stub().resolves({ value: 42 }) } as never, loggerStub(), toolProcessorStub() as never,
    );
    async function* initialStream() {
      yield { choices: [{ delta: { reasoning: "Use " } }] };
      yield { choices: [{ delta: { reasoning: "lookup." } }] };
      yield* toolCallStream("call-1");
    }
    const next = sinon.stub().resolves(streamOf({ choices: [{ delta: { content: "42" }, finish_reason: "stop" }] }));
    const codec = createOpenAICompatibleMessageCodec<Record<string, unknown>>({ preserveToolCallReasoning: true });
    const events = await collect(service.getResponseStream(next, initialStream(), [], "ollama-cloud/test",
      [], codec, testDecoder, "user-1", undefined));
    expect(events.at(-1)).to.deep.include({ type: "message.completed" });
    expect(next.firstCall.args[0][0]).to.include({ role: "assistant", reasoning: "Use lookup." });
  });

  it("rejects a subsequent streamed tool request before executing it", async () => {
    const execute = sinon.stub().resolves({ ok: true });
    const service = new ChatCompletionStreamService(
      { execute } as any,
      loggerStub(),
      toolProcessorStub() as never,
    );
    const createStream = sinon.stub().resolves(toolCallStream("call-2"));
    const events = await collect(service.getResponseStream(
      createStream,
      toolCallStream("call-1"),
      [],
      "ollama/test",
      [],
      testCodec,
      testDecoder,
      "user-1",
      undefined,
      undefined,
      undefined,
      { maximumToolCallTurns: 1, requireCompleteOutput: true },
    ));

    expect(execute.calledOnce).to.equal(true);
    expect(events.at(-1)).to.deep.include({
      type: "error",
      code: "tool_round_limit_exceeded",
      retryable: false,
    });
  });

  it("emits approval.required and does not open another provider stream while parked", async () => {
    const createStream = sinon.stub();
    const approvalEvent = {
      event: "approval.required" as const,
      type: "approval.required" as const,
      approvalRequestId: "approval-1",
      checkpointId: "checkpoint-1",
      summary: "Approve lookup",
      createdAt: "2026-08-20T12:00:00.000Z",
      gatedToolCalls: [],
      completedToolCalls: [],
    };
    const chatCompletionService = {
      handleApprovalAwareToolCompletionResponse: sinon.stub().resolves({
        kind: "approval_required",
        event: approvalEvent,
      }),
    };
    const service = new ChatCompletionStreamService(
      { execute: sinon.stub() } as never,
      loggerStub() as never,
      toolProcessorStub() as never,
      chatCompletionService as never,
    );

    const events = await collect(service.getResponseStream(
      createStream,
      toolCallStream("call-gated"),
      [{ role: "user", content: "Run it" }],
      "groq/model-1",
      [{ name: "lookup" }],
      testCodec,
      testDecoder,
      "user-1",
      "conversation-1",
      undefined,
      { runId: "run-1", userId: "user-1", conversation: { id: "conversation-1" } },
      { runId: "run-1" },
    ));

    expect(events.at(-1)).to.deep.include({
      event: "approval.required",
      checkpointId: "checkpoint-1",
    });
    sinon.assert.notCalled(createStream);
  });

  it("resumes a parked stream before contacting the provider", async () => {
    const resumedMessages = [
      { role: "assistant", content: null, tool_calls: [] },
      { role: "tool", tool_call_id: "call-1", content: "{\"ok\":true}" },
    ];
    const chatCompletionService = {
      resumeToolCompletionResponse: sinon.stub().resolves({
        kind: "continued",
        messages: resumedMessages,
        remainingTools: [],
        continuationTurns: [],
      }),
    };
    const createStream = sinon.stub().resolves(streamOf(
      { choices: [{ delta: { reasoning_content: "After " }, finish_reason: null }] },
      { choices: [{ delta: { reasoning_content: "approval" }, finish_reason: null }] },
      { choices: [{ delta: { content: "Finished" }, finish_reason: null }] },
      { choices: [{ delta: {}, finish_reason: "stop" }] },
    ));
    const service = new ChatCompletionStreamService(
      { execute: sinon.stub() } as never,
      loggerStub() as never,
      toolProcessorStub() as never,
      chatCompletionService as never,
    );
    const checkpoint = { id: "checkpoint-1", provider: "chat_completions" } as never;

    const events = await collect(service.getResponseStream(
      createStream,
      null,
      [{ role: "user", content: "Run it" }],
      "groq/model-1",
      [{ name: "lookup" }],
      testCodec,
      testDecoder,
      "user-1",
      "conversation-1",
      undefined,
      { runId: "run-1", userId: "user-1", conversation: { id: "conversation-1" } },
      {
        runId: "run-1",
        approvalResumeCheckpoint: checkpoint,
        assistantContentPrefix: [
          { type: "reasoning_text", contentItemId: "gaia_reasoning_1", text: "Before" },
          { type: "reasoning_text", contentItemId: "gaia_reasoning_7", text: "Before approval" },
        ],
      },
    ));

    sinon.assert.calledOnce(chatCompletionService.resumeToolCompletionResponse);
    expect(chatCompletionService.resumeToolCompletionResponse.firstCall.args[4]).to.deep.equal([{ name: "lookup" }]);
    expect(createStream.firstCall.args[2]).to.deep.equal([]);
    expect(createStream.firstCall.args[0]).to.deep.equal([
      { role: "user", content: "Run it" },
      ...resumedMessages,
    ]);
    const deltas = events.filter(event => event.type === "message.reasoning_text.delta");
    expect(deltas).to.have.length(2);
    for (const delta of deltas) expect(delta).to.include({ contentItemId: "gaia_reasoning_8" });
    expect(events.at(-1)).to.deep.nested.include({
      type: "message.completed",
      "message.content": [
        { type: "reasoning_text", contentItemId: "gaia_reasoning_8", text: "After approval" },
        { type: "text", contentItemId: "gaia_text_1", text: "Finished" },
      ],
    });
  });

  it("counts restored tool turns against the streaming iteration limit", async () => {
    const resumedMessages = [
      { role: "assistant", content: null, tool_calls: [] },
      { role: "tool", tool_call_id: "call-1", content: "{\"ok\":true}" },
    ];
    const chatCompletionService = {
      resumeToolCompletionResponse: sinon.stub().resolves({
        kind: "continued",
        messages: resumedMessages,
        continuationTurns: [{ assistant: {}, results: [] }],
      }),
      handleApprovalAwareToolCompletionResponse: sinon.stub(),
    };
    const createStream = sinon.stub().resolves(toolCallStream("call-2"));
    const service = new ChatCompletionStreamService(
      { execute: sinon.stub() } as never,
      loggerStub() as never,
      toolProcessorStub() as never,
      chatCompletionService as never,
    );

    const events = await collect(service.getResponseStream(
      createStream,
      null,
      [{ role: "user", content: "Run it" }],
      "groq/model-1",
      [{ name: "lookup" }],
      testCodec,
      testDecoder,
      "user-1",
      "conversation-1",
      undefined,
      { runId: "run-1", userId: "user-1", conversation: { id: "conversation-1" } },
      {
        runId: "run-1",
        approvalResumeCheckpoint: { id: "checkpoint-1", provider: "chat_completions" } as never,
        maximumToolCallTurns: 1,
      },
    ));

    expect(events.at(-1)).to.deep.include({
      type: "error",
      code: "tool_round_limit_exceeded",
      retryable: false,
    });
    sinon.assert.notCalled(chatCompletionService.handleApprovalAwareToolCompletionResponse);
  });
});

async function* streamOf(...chunks: unknown[]) {
  for (const chunk of chunks)
    yield chunk;
}

function toolCallStream(id: string) {
  return streamOf(
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id,
                type: "function",
                function: { name: "lookup", arguments: "{}" },
              }
            ],
          },
          finish_reason: null,
        }
      ],
    },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
  );
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];

  for await (const value of stream)
    values.push(value);

  return values;
}

async function expectIncomplete(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;

    expect.fail("Expected stream to reject");
  } catch (error) {
    expect(error).to.be.instanceOf(LLMResponseIncompleteError);
  }
}

function loggerStub() {
  return {
    info: sinon.stub(),
    warn: sinon.stub(),
    error: sinon.stub(),
    debug: sinon.stub(),
  };
}
