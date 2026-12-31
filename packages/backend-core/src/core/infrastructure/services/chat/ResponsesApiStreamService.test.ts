import { decodeOpenAIResponsesCheckpointItems } from '../../ai/llm/providers/openai/responses/OpenAIResponsesCheckpointCodec.js';
import { miniMaxStream, replayMiniMaxToolTurn } from '../../ai/llm/providers/minimax/MiniMaxResponses.js';
import { createServer } from "node:http";
import { once } from "node:events";
import OpenAI from "openai";
import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { WinstonLoggerService } from "../logging/WinstonLoggerService.js";
import { DefaultToolExecutor } from "../../ai/tools/executors/DefaultToolExecutor.js";
import { DefaultRunApprovalService } from "../runs/approval/DefaultRunApprovalService.js";
import { DefaultToolInvocationService } from "../tools/DefaultToolInvocationService.js";
import { LLMResponseIncompleteError } from "../../../domain/errors/LLMResponseIncompleteError.js";
import { VoiceContextSuspended } from "../../../domain/errors/VoiceContextSuspended.js";
import { OperationCancelledError } from "../../../domain/errors/OperationCancelledError.js";
import { ResponsesApiStreamService } from "./ResponsesApiStreamService.js";
import { TOOL_CORRECTION_INSTRUCTION } from "../../ai/tools/executors/ToolExecutionFailure.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { classifyAIExecutionFailure } from "../../../domain/errors/AIExecutionFailure.js";

const makeConfigService = (maxToolCallIterations = 10) => ({
  getBoolean: sinon.stub().returns(false),
  getNumber: sinon.stub().returns(maxToolCallIterations),
});

const makeToolInvocationService = () => ({
  recordProviderToolInvocation: sinon.stub().callsFake(async ({ providerToolCallId, functionName, status }: any) => ({
    type: "tool_invocation",
    toolInvocationId: `ti-${providerToolCallId}`,
    toolId: functionName,
    functionName,
    status,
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

import { ToolRoundBudget } from '../../../domain/services/runs/ToolRoundBudget.js';

describe("ResponsesApiStreamService", () => {
  for (const maximum of [4, null]) {
    it(`shares a restored ${maximum === null ? 'unlimited' : 'finite'} budget with approved web corrections`, async () => {
      const budget = new ToolRoundBudget(maximum, 3);
      const prepareRequest = sinon.stub().callsFake(async (_binding, input) => input);
      const session = { toolRoundBudget: budget, prepareRequest, assertBinding: sinon.stub().resolves() };
      const service = new ResponsesApiStreamService(makeConfigService(999) as never,
        { info() {}, debug() {}, error() {} } as never, {} as never, {} as never, makeToolInvocationService() as never);
      const create = sinon.stub().callsFake(async () => (async function* () {
        yield { type: 'response.output_text.delta', delta: 'Unverified draft', item_id: 'item' };
        yield { type: 'response.completed', response: { status: 'completed', output: [], id: 'response' } };
      })());
      const review = sinon.stub().onFirstCall().resolves({ kind: 'continue', instruction: 'Read the missing evidence.' })
        .onSecondCall().resolves({ kind: 'final', message: { role: 'assistant', content: [{ type: 'text', text: 'Verified answer' }] } });
      const events = [];

      for await (const event of service.getResponseStream(create as never, {
        messages: [{ role: 'user', content: 'Original task' }], model: 'openai/gpt-6-astra', userId: 'owner',
        toolExecutionContext: { userId: 'owner', executionSession: session as never }, beforeFinalCandidate: review,
      }, { contextAdapter: { continuationIdentity: 'a'.repeat(64) } as never })) events.push(event);

      expect(budget.consumed).to.equal(4);
      expect(review.getCalls().map(call => call.args[1])).to.deep.equal(maximum === null ? [Infinity, Infinity] : [1, 0]);
      sinon.assert.calledTwice(create);
      sinon.assert.calledTwice(prepareRequest);
      expect(events.filter(event => event.type === 'message.completed')).to.have.length(1);
      expect(JSON.stringify(events)).to.include('Verified answer').and.not.include('Unverified draft');
    });
  }

  it('retains silent stream termination for ordinary user cancellation', async () => {
    const controller = new AbortController();

    controller.abort('operator cancelled');
    const createStream = sinon.stub().rejects(new DOMException('Request aborted', 'AbortError'));
    const logger = { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() };
    const service = new ResponsesApiStreamService(makeConfigService() as never, logger as unknown as LoggerService,
      { execute: sinon.stub() } as never, {} as never, makeToolInvocationService() as never);
    const events = [];

    for await (const event of service.getResponseStream(createStream, {
      messages: [], model: 'gpt-6-sol', userId: 'owner', abortSignal: controller.signal,
    })) events.push(event);

    expect(events).to.deep.equal([]);
    sinon.assert.notCalled(logger.error);
  });

  for (const flag of ['subagentBudget', 'subagentCoordination'] as const)
    it(`propagates revoked parent authority before a ${flag} continuation without a local abort`, async () => {
      const cancellation = new OperationCancelledError('The parent task stopped accepting work.');
      const beforeModelContinuation = sinon.stub().rejects(cancellation);
      const execute = sinon.stub().resolves({ found: true });
      const logger = { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() };
      const service = new ResponsesApiStreamService(makeConfigService() as never, logger as unknown as LoggerService,
        { execute } as never, { evaluateToolCallBatch: sinon.stub().resolves({ kind: 'allow' }) } as never,
        makeToolInvocationService() as never);
      const createStream = sinon.stub().resolves((async function* () {
        yield { type: 'response.output_item.done', item: {
          type: 'function_call', name: 'lookup', call_id: 'lookup-call', arguments: '{}',
        } } as any;
        yield { type: 'response.completed', response: { status: 'completed' } } as any;
      })());
      const controller = new AbortController();
      const events = [];
      let failure: unknown;

      try {
        for await (const event of service.getResponseStream(createStream, {
          messages: [], model: 'gpt-6-sol', userId: 'owner', runId: 'child', abortSignal: controller.signal,
          toolExecutionContext: { userId: 'owner', runId: 'child', [flag]: true, beforeModelContinuation },
        })) events.push(event);
      } catch (error) {
        failure = error;
      }

      expect(failure).to.equal(cancellation);
      expect(controller.signal.aborted).to.equal(false);
      expect(events.some(event => event.type === 'error' || event.type === 'message.completed')).to.equal(false);
      sinon.assert.calledOnce(execute);
      sinon.assert.calledOnce(beforeModelContinuation);
      sinon.assert.calledOnce(createStream);
    });

  it("preserves a delegated pre-first-event SSE body failure without retrying or executing a tool", async () => {
    const caller = new AbortController();
    const cause = Object.assign(new Error("private endpoint and socket details"), { code: "ECONNRESET" });
    const error = new TypeError("terminated", { cause });
    let callerAbortedAtRead: boolean | undefined;
    const fetch = sinon.stub().callsFake(async () => new Response(new ReadableStream({
      pull(controller) {
        callerAbortedAtRead = caller.signal.aborted;
        controller.error(error);
      },
    }), { headers: { "Content-Type": "text/event-stream" } }));
    const client = new OpenAI({
      apiKey: "disposable-in-memory-fixture",
      fetch,
      maxRetries: 2
    });
    const createStream = sinon.spy(async () => client.responses.create({
      model: "gpt-6-sol",
      input: "calculate",
      stream: true,
      store: false,
    }, { signal: caller.signal }));
    const execute = sinon.stub();
    const invocations = makeToolInvocationService();
    const logger = {
      debug: sinon.stub(),
      info: sinon.stub(),
      error: sinon.stub()
    };
    const service = new ResponsesApiStreamService(makeConfigService() as any, logger as any,
      { execute } as any, {} as any, invocations as any);
    const events = [];

    for await (const event of service.getResponseStream(createStream, {
      messages: [{ role: "user", content: "calculate" }],
      model: "gpt-6-sol",
      userId: "user",
      runId: "run",
      abortSignal: caller.signal,
      toolExecutionContext: { userId: 'user', runId: 'run', subagentBudget: true },
    })) events.push(event);

    sinon.assert.calledOnce(fetch);
    sinon.assert.calledOnce(createStream);
    sinon.assert.notCalled(execute);
    sinon.assert.notCalled(invocations.recordProviderToolInvocation);
    expect(callerAbortedAtRead).to.equal(false);
    expect(caller.signal.aborted).to.equal(false);
    expect(events).to.have.length(1);
    expect(events[0]).to.include({
      type: "error",
      code: "provider_unavailable",
      retryable: true
    });
    expect(classifyAIExecutionFailure(events[0]).code).to.equal("provider_unavailable");
    expect(JSON.stringify(events)).not.to.include("private").and.not.to.include("ECONNRESET");
    expect(events.some(event => event.type === "message.completed")).to.equal(false);
  });

  it("does not retry an actual interrupted SSE answer after a recorded tool result", async () => {
    let requestCount = 0;
    const server = createServer((request, response) => {
      requestCount++;
      request.resume();
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(`event: response.output_text.delta\ndata: ${JSON.stringify({
        type: "response.output_text.delta",
        delta: "The result",
        item_id: "answer",
        output_index: 0,
        content_index: 0,
        sequence_number: 1,
      })}\n\n`);
      setTimeout(() => response.destroy(), 50);
    });

    server.listen(0, "127.0.0.1");
    await once(server, "listening");

    try {
      const address = server.address();

      if (!address || typeof address === "string")
        throw new Error("Loopback fixture address unavailable");

      const client = new OpenAI({
        apiKey: "disposable-loopback-fixture",
        baseURL: `http://127.0.0.1:${address.port}`,
        maxRetries: 2,
        timeout: 1000,
      });
      const createStream = sinon.spy(async () => client.responses.create({
        model: "gpt-6-sol",
        input: "Report the recorded calculation",
        stream: true,
        store: false,
      }));
      const execute = sinon.stub();
      const logger = {
        debug: sinon.stub(),
        info: sinon.stub(),
        error: sinon.stub()
      };
      const service = new ResponsesApiStreamService(makeConfigService() as any, logger as any,
        { execute } as any, {} as any, makeToolInvocationService() as any);
      const events = [];

      for await (const event of service.getResponseStream(createStream, {
        messages: [{ role: "user", content: "calculate" }],
        model: "gpt-6-sol",
        userId: "user",
        runId: "run",
        assistantContentPrefix: [{
          type: "tool_invocation",
          toolInvocationId: "completed-calculation",
          toolId: "calculator",
          functionName: "calculator",
          status: "completed",
        }],
      })) events.push(event);

      expect(requestCount).to.equal(1);
      sinon.assert.calledOnce(createStream);
      sinon.assert.notCalled(execute);
      expect(events.some(event => event.type === "message.completed")).to.equal(false);
      expect(events.find(event => event.type === "error")).to.include({ code: "provider_unavailable", retryable: true });
      expect(logger.error.firstCall.args[1]).to.include({ errorName: "TypeError", transportCode: "UND_ERR_SOCKET" });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it("delivers a saved answer from an exact approval without preparing another provider request", async () => {
    const call = { providerCallId: 'call_run', toolName: 'calculator', toolArguments: { a: 17, b: 23 },
      toolArgumentsHash: 'hash', approvalRequired: true, approvalStatus: 'approved', executionStatus: 'succeeded', output: 391 };
    const checkpoint = { id: 'checkpoint', runId: 'run', approvalRequestId: 'approval', status: 'consumed',
      toolCalls: [call], continuationDelta: [] };
    const approvals = { markCheckpointExecuting: sinon.stub().resolves(checkpoint),
      markCheckpointConsumed: sinon.stub().resolves(checkpoint), hashToolArguments: sinon.stub().returns('hash'),
      resolveProviderContinuation: sinon.stub().resolves([]) };
    const prepareRequest = sinon.stub().rejects(new Error('unexpected provider preparation'));
    const session = { toolRoundBudget: new ToolRoundBudget(3), assertBinding: sinon.stub().resolves(), prepareRequest };
    const invocations = { ...makeToolInvocationService(), readVoiceAnswer: () => '391' };
    const service = new ResponsesApiStreamService(makeConfigService() as never, { info() { }, debug() { }, error() { } } as never,
      {} as never, approvals as never, invocations as never);
    const create = sinon.stub().rejects(new Error('unexpected model request'));
    const events = [];

    for await (const event of service.getResponseStream(create, {
      messages: [], model: 'openai/gpt-6-astra', userId: 'owner', runId: 'run', approvalResumeCheckpoint: checkpoint as never,
      toolExecutionContext: { userId: 'owner', runId: 'run', executionSession: session as never,
        voiceTaskCoordination: true, selectedFunctionNames: ['calculator'], voiceAnswerOnResume: {
          runId: 'run', messageId: 'message', contextRevision: 1, contextHash: 'context', sourceHash: 'source',
          schemaHash: 'schema', name: 'calculator', arguments: JSON.stringify(call.toolArguments), receiptAnswersRequest: true,
        } },
    }, { contextAdapter: { continuationIdentity: 'a'.repeat(64) } as never })) events.push(event);

    const complete = events.find(event => event.type === 'message.completed');
    expect(complete).to.have.nested.property('message.content[1].text', '391');
    sinon.assert.calledOnce(approvals.markCheckpointConsumed);
    sinon.assert.notCalled(prepareRequest);
    sinon.assert.notCalled(create);
  });

  it("retains a completed approved operation when its answer stream disconnects without retrying execution", async () => {
    const call = {
      providerCallId: "approved-call",
      toolName: "calculator",
      toolArguments: { a: 37, b: 14 },
      toolArgumentsHash: "hash",
      approvalRequired: true,
      approvalStatus: "approved",
      executionStatus: "pending",
    };
    const checkpoint = {
      id: "checkpoint",
      approvalRequestId: "exact-approval",
      toolCalls: [call],
      continuationDelta: []
    };
    const completed = {
      ...checkpoint,
      toolCalls: [{
        ...call,
        executionStatus: "succeeded",
        output: 518
      }]
    };
    const approvals = {
      markCheckpointExecuting: sinon.stub().resolves(checkpoint),
      markCheckpointConsumed: sinon.stub().resolves(completed),
      hashToolArguments: sinon.stub().returns("hash"),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([call]),
      recordCheckpointToolCallResults: sinon.stub().resolves(completed),
    };
    const execute = sinon.stub().resolves(518);
    const logger = {
      debug: sinon.stub(),
      info: sinon.stub(),
      error: sinon.stub()
    };
    const cause = Object.assign(new Error("private endpoint and socket details"), { code: "UND_ERR_SOCKET" });
    const createStream = sinon.stub().resolves((async function*() {
      yield { type: "response.output_text.delta", delta: "The result" } as any;

      throw new TypeError("terminated", { cause });
    })());
    const service = new ResponsesApiStreamService(makeConfigService() as any, logger as any,
      { execute } as any, approvals as any, makeToolInvocationService() as any);
    const events = [];

    for await (const event of service.getResponseStream(createStream, {
      messages: [{ role: "user", content: "calculate" }],
      model: "gpt-6-sol",
      userId: "user",
      runId: "run",
      approvalResumeCheckpoint: checkpoint as any,
    })) events.push(event);

    sinon.assert.calledOnce(execute);
    sinon.assert.calledOnce(createStream);
    sinon.assert.calledOnce(approvals.recordCheckpointToolCallResults);
    sinon.assert.calledOnce(approvals.markCheckpointConsumed);
    expect(events.some(event => event.type === "message.completed")).to.equal(false);
    expect(events.some(event => event.type === "error")).to.equal(true);
    expect(events.find(event => event.type === "error")).to.include({ code: "provider_unavailable", retryable: true });
    expect(JSON.stringify(events)).not.to.include("private").and.not.to.include("UND_ERR_SOCKET");
    expect(events.find(event => event.type === "message.tool_invocation.updated")).to.have.nested.property("toolInvocation.status", "completed");
    expect(logger.error.firstCall.args).to.deep.equal(["Responses stream failed", {
      runId: "run",
      model: "gpt-6-sol",
      continuationIndex: 0,
      approvalResumed: true,
      errorName: "TypeError",
      transportCode: "UND_ERR_SOCKET",
    }]);
    expect(JSON.stringify(logger.error.firstCall.args)).not.to.include("private");
  });

  it("omits unknown or oversized cause codes from stream diagnostics", async () => {
    for (const code of ["UND_ERR_PRIVATE_ENDPOINT", "UND_ERR_" + "PRIVATE".repeat(100)]) {
      const logger = {
        debug: sinon.stub(),
        info: sinon.stub(),
        error: sinon.stub()
      };
      const cause = Object.assign(new Error("private socket details"), { code });
      const createStream = sinon.stub().resolves((async function*() {
        yield { type: "response.output_text.delta", delta: "Hello" } as any;

        throw new TypeError("terminated", { cause });
      })());
      const service = new ResponsesApiStreamService(makeConfigService() as any, logger as any,
        { execute: sinon.stub() } as any, {} as any, makeToolInvocationService() as any);
      const events = [];

      for await (const event of service.getResponseStream(createStream, {
        messages: [{ role: "user", content: "hello" }],
        model: "gpt-6-sol",
        userId: "user",
        runId: "run",
      })) {
        events.push(event);
      }

      expect(logger.error.firstCall.args[1]).not.to.have.property("transportCode");
      expect(JSON.stringify(logger.error.firstCall.args)).not.to.include("PRIVATE").and.not.to.include("private");
      expect(JSON.stringify(events)).not.to.include("PRIVATE").and.not.to.include("private");
      expect(events.find(event => event.type === "error")).to.include({ code: "ai_execution_failed", retryable: true });
      sinon.assert.calledOnce(createStream);
    }
  });

  it("propagates clarification suspension without emitting a failed message or continuing the provider", async () => {
    const suspension = new VoiceContextSuspended("task", "hold", "Which location?");
    const execute = sinon.stub().rejects(suspension);
    const logger = { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() };
    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      logger as unknown as LoggerService,
      { execute } as any,
      { evaluateToolCallBatch: sinon.stub().resolves({ kind: "allow" }) } as any,
      makeToolInvocationService() as any,
    );
    const createStream = sinon.stub().resolves((async function*() {
      yield {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name: "lookup",
          call_id: "original-call",
          arguments: "{}",
        }
      } as any;
      yield { type: "response.completed", response: { status: "completed" } } as any;
    })());

    const events = [];
    let failure: unknown;

    try {
      for await (const event of service.getResponseStream(createStream, {
        messages: [{ role: "user", content: "Weather?" }],
        model: "gpt-6-astra",
        userId: "user",
        runId: "run",
      }))
        events.push(event);
    } catch (error) {
      failure = error;
    }

    expect(failure).to.equal(suspension);
    expect(events.some(event => event.type === "error" || event.type === "message.completed")).to.equal(false);
    sinon.assert.calledOnce(createStream);
    sinon.assert.calledOnce(execute);
    sinon.assert.notCalled(logger.error);
  });

  for (const functionName of ["generate_image", "edit_image", "lookup"]) {
    it(`completes ${functionName} results without requiring assistant text`, async () => {
      const execute = sinon.stub().resolves({ images: [{ type: "image", mediaId: "saved-image" }] });
      const service = new ResponsesApiStreamService(
        makeConfigService() as any,
        { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
        { execute } as any,
        { evaluateToolCallBatch: sinon.stub().resolves({ kind: "allow" }) } as any,
        makeToolInvocationService() as any,
      );
      const createStream = sinon.stub();

      createStream.onFirstCall().resolves((async function*() {
        yield {
          type: "response.output_item.done",
          item: {
            type: "function_call",
            name: functionName,
            call_id: "call-image",
            arguments: "{}",
          }
        } as any;
        yield { type: "response.completed", response: { status: "completed" } } as any;
      })());
      createStream.onSecondCall().resolves((async function*() {
        yield { type: "response.completed", response: { status: "completed", output: [] } } as any;
      })());

      const events = [];

      for await (const event of service.getResponseStream(createStream, {
        messages: [{ role: "user", content: "Create an image" }],
        model: "gpt-6-astra",
        userId: "user-1",
        runId: "run-1",
      }))
        events.push(event);

      const completed = events.find(event => event.type === "message.completed");

      expect(completed && "message" in completed && completed.message?.content).to.deep.equal([
        {
          type: "tool_invocation",
          toolInvocationId: "ti-call-image",
          toolId: functionName,
          functionName,
          status: "completed",
        }
      ]);
      sinon.assert.calledOnce(execute);
      sinon.assert.calledTwice(createStream);
    });
  }

  for (const terminalType of ["response.failed", "response.incomplete", "error"] as const) {
    it(`rejects ${terminalType} in ordinary chat even after a completed image`, async () => {
      const execute = sinon.stub();
      const service = new ResponsesApiStreamService(
        makeConfigService() as any,
        { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
        { execute } as any,
        {} as any,
        makeToolInvocationService() as any,
      );
      const createStream = sinon.stub().resolves((async function*() {
        yield {
          type: terminalType,
          response: {
            status: terminalType.split(".")[1],
            error: { code: "server_error", message: "PRIVATE" },
            incomplete_details: { reason: "max_output_tokens" },
          },
          message: "PRIVATE"
        } as any;
      })());

      const events = [];
      let failure: unknown;

      try {
        for await (const event of service.getResponseStream(createStream, {
          messages: [],
          model: "gpt-6-astra",
          userId: "user-1",
          runId: "run-1",
          assistantContentPrefix: [
            {
              type: "tool_invocation",
              toolInvocationId: "ti-image",
              toolId: "edit_image",
              functionName: "edit_image",
              status: "completed"
            }
          ],
        }))
          events.push(event);
      } catch (error) {
        failure = error;
      }

      expect(failure).to.be.instanceOf(LLMResponseIncompleteError);
      expect(String(failure)).not.to.include("PRIVATE");
      expect(events.some(event => event.type === "message.completed")).to.equal(false);
      sinon.assert.notCalled(execute);
    });
  }

  it("does not carry a completed tool turn into an interrupted later provider stream", async () => {
    const execute = sinon.stub().resolves({ images: [{ mediaId: "saved-image" }] });
    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
      { execute } as any,
      { evaluateToolCallBatch: sinon.stub().resolves({ kind: "allow" }) } as any,
      makeToolInvocationService() as any
    );
    const createStream = sinon.stub();

    createStream.onFirstCall().resolves((async function*() {
      yield {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name: "edit_image",
          call_id: "image",
          arguments: "{}"
        }
      } as any;
      yield { type: "response.completed", response: { status: "completed" } } as any;
    })());
    createStream.onSecondCall().resolves((async function*() {
      yield* [];
    })());

    const events = [];

    for await (const event of service.getResponseStream(createStream, {
      messages: [],
      model: "gpt-6-astra",
      userId: "user-1",
      runId: "run-1"
    }))
      events.push(event);

    sinon.assert.calledTwice(createStream);
    sinon.assert.calledOnce(execute);
    expect(events.some(event => event.type === "message.completed")).to.equal(false);
  });

  it("does not turn an interrupted text-free continuation into success", async () => {
    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
      {} as any,
      {} as any,
      makeToolInvocationService() as any,
    );
    const events = [];

    for await (const event of service.getResponseStream(
      sinon.stub().resolves((async function*() {
        yield* [];
      })()), {
      messages: [],
      model: "gpt-6-astra",
      userId: "user-1",
      assistantContentPrefix: [
        {
          type: "tool_invocation",
          toolInvocationId: "ti-image",
          toolId: "edit_image",
          functionName: "edit_image",
          status: "completed"
        }
      ],
    },
    ))
      events.push(event);

    expect(events).to.deep.equal([]);
  });

  it("observes 1,000 streaming deltas without logging each delta", async () => {
    const loggerService = { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() };
    const streamObservabilityRecorder = {
      observe: sinon.stub(),
      complete: sinon.stub(),
      flush: sinon.stub(),
      stop: sinon.stub().resolves(),
    };

    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      loggerService as any,
      { execute: sinon.stub() } as any,
      {} as any,
      makeToolInvocationService() as any,
      streamObservabilityRecorder as any,
    );

    const createResponsesStream = sinon.stub().resolves((async function*() {
      for (let index = 0; index < 1_000; index += 1) {
        yield { type: "response.output_text.delta", delta: "private generated text" } as any;
      }

      yield { type: "response.completed", response: { status: "completed" } } as any;
    })());

    const events = [];

    for await (const event of service.getResponseStream(createResponsesStream, {
      messages: [{ role: "user", content: "review" }],
      model: "gpt-5.6",
      userId: "service-user",
      runId: "run-1",
    })) {
      events.push(event);
    }

    expect(events.filter(event => event.type === "message.delta")).to.have.length(1_000);
    expect(loggerService.debug.callCount).to.equal(1);
    expect(loggerService.debug.firstCall.args[0]).to.equal(
      "[ResponsesApiStreamService] Provider stream opened",
    );
    expect(JSON.stringify(streamObservabilityRecorder.observe.getCalls().map(call => call.args)))
      .not.to.include("private generated text");
  });

  it("rejects tool-enabled complete-output streams before provider or durable work begins", async () => {
    const toolInvocationService = makeToolInvocationService();
    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
      { execute: sinon.stub() } as any,
      {} as any,
      toolInvocationService as any,
    );

    const createResponsesStream = sinon.stub();

    let failure: unknown;

    try {
      for await (const _event of service.getResponseStream(createResponsesStream, {
        messages: [{ role: "user", content: "review" }],
        model: "gpt-5.6",
        userId: "service-user",
        tools: [{ type: "function", function: { name: "search", parameters: {} } }] as any,
        requireCompleteOutput: true,
      })) {
        // The incompatible contract must fail before producing output.
      }
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.equal(
      "Complete-output streaming does not support tool execution",
    );
    sinon.assert.notCalled(createResponsesStream);
    sinon.assert.notCalled(toolInvocationService.recordProviderToolInvocation);
  });

  it("rejects approval-resume complete-output streams before checkpoint work begins", async () => {
    const markCheckpointExecuting = sinon.stub();
    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
      { execute: sinon.stub() } as any,
      { markCheckpointExecuting } as any,
      makeToolInvocationService() as any,
    );

    const createResponsesStream = sinon.stub();

    let failure: unknown;

    try {
      for await (const _event of service.getResponseStream(createResponsesStream, {
        messages: [{ role: "user", content: "review" }],
        model: "gpt-5.6",
        userId: "service-user",
        approvalResumeCheckpoint: { id: "checkpoint-1" } as any,
        requireCompleteOutput: true,
      })) {
        // The incompatible contract must fail before checkpoint execution.
      }
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.equal(
      "Complete-output streaming does not support tool execution",
    );
    sinon.assert.notCalled(createResponsesStream);
    sinon.assert.notCalled(markCheckpointExecuting);
  });

  it("forwards structured-output requirements and rejects incomplete streams", async () => {
    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
      { execute: sinon.stub() } as any,
      {} as any,
      makeToolInvocationService() as any,
    );

    const createResponsesStream = sinon.stub().resolves((async function*() {
      yield {
        type: "response.incomplete",
        response: {
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
        },
      } as any;
    })());

    let failure: unknown;

    try {
      for await (const _event of service.getResponseStream(createResponsesStream, {
        messages: [{ role: "user", content: "review" }],
        model: "gpt-5.6",
        userId: "service-user",
        outputFormat: "json_object",
        requireCompleteOutput: true,
      })) {
        // An incomplete event must terminate the stream before any event is exposed.
      }
    } catch (error) {
      failure = error;
    }

    expect(createResponsesStream.firstCall.args[0]).to.include({
      outputFormat: "json_object",
      requireCompleteOutput: true,
    });
    expect(failure).to.be.instanceOf(LLMResponseIncompleteError);
    expect((failure as LLMResponseIncompleteError).reason).to.equal("max_output_tokens");
  });

  it("does not persist tool invocations from an incomplete required-output stream", async () => {
    const toolInvocationService = makeToolInvocationService();
    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
      { execute: sinon.stub() } as any,
      {} as any,
      toolInvocationService as any,
    );

    const createResponsesStream = sinon.stub().resolves((async function*() {
      yield {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name: "submit_review_findings",
          call_id: "call-incomplete",
          arguments: "{\"findings\":[]}",
        },
      } as any;
      yield {
        type: "response.incomplete",
        response: {
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
        },
      } as any;
    })());

    let failure: unknown;

    try {
      for await (const _event of service.getResponseStream(createResponsesStream, {
        messages: [{ role: "user", content: "review" }],
        model: "gpt-5.6",
        userId: "service-user",
        runId: "run-1",
        outputFormat: "json_object",
        requireCompleteOutput: true,
      })) {
        // Required-output events are interpreted only after completion is confirmed.
      }
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(LLMResponseIncompleteError);
    sinon.assert.notCalled(toolInvocationService.recordProviderToolInvocation);
  });

  it("persists deferred tool invocations only after required output completes", async () => {
    const toolInvocationService = makeToolInvocationService();
    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
      { execute: sinon.stub() } as any,
      {} as any,
      toolInvocationService as any,
    );

    const createResponsesStream = sinon.stub().resolves((async function*() {
      yield {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name: "submit_review_findings",
          call_id: "call-complete",
          arguments: "{\"findings\":[]}",
        },
      } as any;
      yield {
        type: "response.completed",
        response: { status: "completed" },
      } as any;
    })());

    const events = [];

    for await (const event of service.getResponseStream(createResponsesStream, {
      messages: [{ role: "user", content: "review" }],
      model: "gpt-5.6",
      userId: "service-user",
      runId: "run-1",
      outputFormat: "json_object",
      requireCompleteOutput: true,
    })) {
      events.push(event);
    }

    sinon.assert.calledOnce(toolInvocationService.recordProviderToolInvocation);
    expect(events.filter(event => event.type === "message.tool_invocation.updated")).to.have.length(1);
  });

  for (const testCase of [
    {
      name: "failed",
      events: [
        {
          type: "response.output_text.delta",
          delta: "{\"files\":",
        },
        {
          type: "response.failed",
          response: {
            status: "failed",
            error: { code: "server_error", message: "provider failed" },
          },
        },
      ],
      reason: "server_error",
    },
    {
      name: "unterminated",
      events: [
        {
          type: "response.output_text.delta",
          delta: "{\"files\":",
        }
      ],
      reason: "stream_terminated_without_completion",
    },
  ] as const) {
    it(`rejects ${testCase.name} streams when complete output is required`, async () => {
      const service = new ResponsesApiStreamService(
        makeConfigService() as any,
        { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
        { execute: sinon.stub() } as any,
        {} as any,
        makeToolInvocationService() as any,
      );
      const createResponsesStream = sinon.stub().resolves((async function*() {
        for (const event of testCase.events)
          yield event as any;
      })());

      let failure: unknown;
      const exposedEvents = [];

      try {
        for await (const event of service.getResponseStream(createResponsesStream, {
          messages: [{ role: "user", content: "review" }],
          model: "gpt-5.6",
          userId: "service-user",
          outputFormat: "json_object",
          requireCompleteOutput: true,
        })) {
          exposedEvents.push(event);
        }
      } catch (error) {
        failure = error;
      }

      expect(exposedEvents).to.deep.equal([]);
      expect(failure).to.be.instanceOf(LLMResponseIncompleteError);
      expect((failure as LLMResponseIncompleteError).reason).to.equal(testCase.reason);
    });
  }

  it("accepts required output only after a completed terminal event", async () => {
    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
      { execute: sinon.stub() } as any,
      {} as any,
      makeToolInvocationService() as any,
    );

    const createResponsesStream = sinon.stub().resolves((async function*() {
      yield {
        type: "response.output_text.delta",
        delta: "{\"files\":[]}",
      } as any;
      yield {
        type: "response.completed",
        response: { status: "completed" },
      } as any;
    })());

    const events = [];

    for await (const event of service.getResponseStream(createResponsesStream, {
      messages: [{ role: "user", content: "review" }],
      model: "gpt-5.6",
      userId: "service-user",
      outputFormat: "json_object",
      requireCompleteOutput: true,
    })) {
      events.push(event);
    }

    expect(events.some(event => event.type === "message.delta")).to.equal(true);
    expect(events.some(event => event.type === "message.completed")).to.equal(true);
  });

  it("coalesces required-output deltas while waiting for terminal completion", async () => {
    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
      { execute: sinon.stub() } as any,
      {} as any,
      makeToolInvocationService() as any,
    );
    const chunks = Array.from({ length: 100 }, (_, index) => String(index % 10));
    const createResponsesStream = sinon.stub().resolves((async function*() {
      for (const delta of chunks) {
        yield { type: "response.output_text.delta", delta } as any;
      }

      yield {
        type: "response.completed",
        response: { status: "completed" },
      } as any;
    })());

    const events = [];

    for await (const event of service.getResponseStream(createResponsesStream, {
      messages: [{ role: "user", content: "review" }],
      model: "gpt-5.6",
      userId: "service-user",
      outputFormat: "json_object",
      requireCompleteOutput: true,
    })) {
      events.push(event);
    }

    const deltas = events.filter(event => event.type === "message.delta") as Array<{ delta: string }>;

    expect(deltas).to.have.length(1);
    expect(deltas[0]?.delta).to.equal(chunks.join(""));
    expect(events.filter(event => event.type === "message.completed")).to.have.length(1);
    expect(events.map(event => event.sequence_number))
      .to.deep.equal(events.map((_event, index) => index));
  });

  it("preserves interleaved event ordering while coalescing adjacent required-output deltas", async () => {
    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
      { execute: sinon.stub() } as any,
      {} as any,
      makeToolInvocationService() as any,
    );

    const createResponsesStream = sinon.stub().resolves((async function*() {
      yield { type: "response.output_text.delta", delta: "first" } as any;
      yield {
        type: "response.output_item.added",
        item: {
          id: "call-1",
          type: "function_call",
          name: "lookup_value",
          call_id: "call-1",
          arguments: "{}",
        },
      } as any;
      yield { type: "response.output_text.delta", delta: "second" } as any;
      yield {
        type: "response.completed",
        response: { status: "completed" },
      } as any;
    })());

    const events = [];

    for await (const event of service.getResponseStream(createResponsesStream, {
      messages: [{ role: "user", content: "review" }],
      model: "gpt-5.6",
      userId: "service-user",
      outputFormat: "json_object",
      requireCompleteOutput: true,
    })) {
      events.push(event);
    }

    expect(events.slice(0, 3).map(event => event.type)).to.deep.equal([
      "message.delta",
      "tool_call",
      "message.delta",
    ]);
    expect(events.filter(event => event.type === "message.delta")
      .map(event => "delta" in event ? event.delta : undefined)).to.deep.equal(["first", "second"]);
    expect(events.map(event => event.sequence_number))
      .to.deep.equal(events.map((_event, index) => index));
  });

  it("emits completed tool invocation updates for approved checkpoint tool calls when resuming", async () => {
    const execute = sinon.stub().resolves({ saved: true });
    const loggerService = {
      debug: sinon.stub(),
      info: sinon.stub(),
      error: sinon.stub(),
    };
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
    const runApprovalService = {
      markCheckpointExecuting: sinon.stub().resolves(checkpoint),
      markCheckpointConsumed: sinon.stub().resolves(completedCheckpoint),
      hashToolArguments: sinon.stub().returns("hash"),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([checkpoint.toolCalls[0]]),
      recordCheckpointToolCallResults: sinon.stub().resolves(completedCheckpoint),
    };
    const toolInvocationService = makeToolInvocationService();
    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      loggerService as any,
      { execute } as any,
      runApprovalService as any,
      toolInvocationService as any,
    );

    const createResponsesStream = sinon.stub().resolves((async function*() {
      yield {
        type: "response.output_text.delta",
        delta: "Done.",
      } as any;
    })());

    const reserve = sinon.stub().resolves();
    const events = [];

    for await (const event of service.getResponseStream(createResponsesStream, {
      messages: [{ role: "user", content: "do it" }],
      model: "gpt-5.4",
      userId: "user-1",
      runId: "run-1",
      approvalResumeCheckpoint: checkpoint as any,
      toolExecutionContext: { userId: "user-1", runId: "run-1", beforeFirstModelRequest: reserve },
      assistantContentPrefix: [
        { type: "reasoning_text", text: "I should plan before calling the tool." },
        {
          type: "tool_invocation",
          toolInvocationId: "ti-call-gated",
          toolId: "requires_approval",
          functionName: "requires_approval",
          status: "requires_approval",
        },
      ],
    })) {
      events.push(event);
    }

    sinon.assert.calledOnce(reserve);
    sinon.assert.callOrder(execute, reserve, createResponsesStream);
    const resumedInput = createResponsesStream.firstCall.args[0].messages;

    expect(resumedInput.find((item: any) => item.type === "function_call_output")).to.deep.equal({
      type: "function_call_output",
      call_id: "call-gated",
      output: '{"saved":true}',
    });
    expect(resumedInput.at(-1)).to.include({ role: "developer" });
    expect(resumedInput.at(-1).content).to.include('"decision":"approved"');
    expect(resumedInput.at(-1).content).to.include('"executionStatus":"succeeded"');
    sinon.assert.calledOnce(execute);

    const toolInvocationEvent = events.find((event) => event.type === "message.tool_invocation.updated") as any;
    const finalEvent = events.find((event) => event.type === "message.completed") as any;

    expect(toolInvocationEvent?.toolInvocation).to.deep.include({
      toolInvocationId: "ti-call-gated",
      functionName: "requires_approval",
      status: "completed",
    });
    expect(finalEvent?.message.content).to.deep.equal([
      { type: "reasoning_text", text: "I should plan before calling the tool." },
      {
        type: "tool_invocation",
        toolInvocationId: "ti-call-gated",
        toolId: "requires_approval",
        functionName: "requires_approval",
        status: "completed",
      },
      { type: "text", contentItemId: "gaia_text_1", text: "Done." },
    ]);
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

  it("maps provider reasoning item ids to GAIA content item ids", async () => {
    const execute = sinon.stub().resolves({ ok: true });
    const loggerService = {
      debug: sinon.stub(),
      info: sinon.stub(),
      error: sinon.stub(),
    };
    const runApprovalService = {
      evaluateToolCallBatch: sinon.stub().resolves({ kind: "allow" }),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([]),
    };

    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      loggerService as any,
      { execute } as any,
      runApprovalService as any,
      makeToolInvocationService() as any,
    );

    const createResponsesStream = sinon.stub().resolves((async function*() {
      yield {
        type: "response.reasoning_summary_text.delta",
        item_id: "rs_123",
        delta: "Need",
      } as any;
      yield {
        type: "response.reasoning_summary_text.done",
        item_id: "rs_123",
        text: "Need a lookup.",
      } as any;
      yield {
        type: "response.output_text.delta",
        delta: "The answer is 42.",
      } as any;
    })());

    const events = [];

    for await (const event of service.getResponseStream(createResponsesStream, {
      messages: [{ role: "user", content: "answer this" }],
      model: "gpt-5.4",
      userId: "user-1",
      runId: "run-1",
    })) {
      events.push(event);
    }

    const reasoningDeltaEvent = events.find((event) => event.type === "message.reasoning_text.delta") as any;
    const reasoningDoneEvent = events.find((event) => event.type === "message.reasoning_text.done") as any;
    const finalEvent = events.find((event) => event.type === "message.completed") as any;

    expect(reasoningDeltaEvent?.contentItemId).to.equal("gaia_reasoning_1");
    expect(reasoningDoneEvent?.contentItemId).to.equal("gaia_reasoning_1");
    expect(reasoningDoneEvent?.summarySource).to.equal("responses");
    expect(finalEvent?.message.content).to.deep.equal([
      { type: "reasoning_text", contentItemId: "gaia_reasoning_1", text: "Need a lookup." },
      { type: "text", contentItemId: "gaia_text_1", text: "The answer is 42." },
    ]);
  });

  for (const model of ["meta/muse-wonder-1.0", "meta/muse-spark-1.3", "openai/gpt-6.1-sol"]) {
    it(`upserts repeated reasoning parts without collapsing distinct summaries for ${model}`, async () => {
      const sandbox = sinon.createSandbox();
      const config = sandbox.createStubInstance(ConfigService);

      config.getNumber.returns(10);

      const executor = sandbox.createStubInstance(DefaultToolExecutor);
      const service = new ResponsesApiStreamService(
        config,
        sandbox.createStubInstance(WinstonLoggerService),
        executor,
        sandbox.createStubInstance(DefaultRunApprovalService),
        sandbox.createStubInstance(DefaultToolInvocationService),
      );
      const summary: OpenAI.Responses.ResponseReasoningSummaryTextDoneEvent = {
        type: "response.reasoning_summary_text.done",
        item_id: "reasoning-1",
        output_index: 0,
        summary_index: 0,
        sequence_number: 1,
        text: "Initial plan.",
      };
      const providerEvents: OpenAI.Responses.ResponseStreamEvent[] = [
        summary,
        { ...summary, sequence_number: 2 },
        {
          type: "response.reasoning_summary_text.delta",
          item_id: "reasoning-1",
          output_index: 0,
          summary_index: 1,
          sequence_number: 3,
          delta: "Updated plan.",
        },
        { ...summary, text: "Updated plan.", sequence_number: 4 },
        { ...summary, summary_index: 1, text: "Updated plan.", sequence_number: 5 },
        { ...summary, item_id: "reasoning-2", text: "Updated plan.", sequence_number: 6 },
        {
          type: "response.output_text.delta",
          item_id: "answer",
          output_index: 2,
          content_index: 0,
          sequence_number: 7,
          delta: "Done.",
          logprobs: [],
        },
      ];
      const createStream = async () => (async function* () {
        yield* providerEvents;
      })();
      const events = [];

      try {
        for await (const event of service.getResponseStream(createStream, {
          model,
          messages: [{ role: "user", content: "Answer this." }],
          userId: "user-1",
          assistantContentPrefix: [
            { type: "reasoning_text", contentItemId: "gaia_reasoning_1", text: "Before approval." },
          ],
        })) {
          events.push(event);
        }

        const completed = events.filter(event => event.type === "message.completed");

        expect(completed).to.have.length(1);
        expect("message" in completed[0] && completed[0].message?.content).to.deep.equal([
          { type: "reasoning_text", contentItemId: "gaia_reasoning_1", text: "Before approval." },
          { type: "reasoning_text", contentItemId: "gaia_reasoning_2", text: "Updated plan." },
          { type: "reasoning_text", contentItemId: "gaia_reasoning_3", text: "Updated plan." },
          { type: "reasoning_text", contentItemId: "gaia_reasoning_4", text: "Updated plan." },
          { type: "text", contentItemId: "gaia_text_1", text: "Done." },
        ]);

        const reasoningDone = events.filter(event => event.type === "message.reasoning_text.done");
        const reasoningDelta = events.find(event => event.type === "message.reasoning_text.delta");

        expect(reasoningDone).to.have.length(4);
        expect(reasoningDelta).to.have.property("contentItemId", "gaia_reasoning_3");
        sinon.assert.notCalled(executor.execute);
      } finally {
        sandbox.restore();
      }
    });
  }

  it("executes safe streaming tool calls and pauses only gated calls when approval is required", async () => {
    const execute = sinon.stub().resolves({ weather: "sunny" });
    const loggerService = {
      debug: sinon.stub(),
      info: sinon.stub(),
      error: sinon.stub(),
    };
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

    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      loggerService as any,
      { execute } as any,
      runApprovalService as any,
      makeToolInvocationService() as any,
    );

    const createResponsesStream = sinon.stub().resolves((async function*() {
      yield {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name: "safe_lookup",
          call_id: "call-safe",
          arguments: "{\"query\":\"weather\"}",
        },
      } as any;
      yield {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name: "requires_approval",
          call_id: "call-gated",
          arguments: "{\"target\":\"external-system\"}",
        },
      } as any;
    })());

    const events = [];

    for await (const event of service.getResponseStream(createResponsesStream, {
      messages: [{ role: "user", content: "do two things" }],
      model: "gpt-5.4",
      userId: "user-1",
      runId: "run-1",
    })) {
      events.push(event);
    }

    const approvalEvent = events.find((event) => event.type === "approval.required") as any;
    const toolInvocationEvents = events.filter((event) => event.type === "message.tool_invocation.updated");

    expect(toolInvocationEvents).to.have.length(4);
    expect(approvalEvent).to.deep.include({
      event: "approval.required",
      type: "approval.required",
      approvalRequestId: "approval-1",
      checkpointId: "checkpoint-1",
    });
    expect(approvalEvent.gatedToolCalls).to.have.length(1);
    expect(approvalEvent.completedToolCalls).to.deep.equal([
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
    sinon.assert.calledOnce(createResponsesStream);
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

  it("executes all streaming tool calls and continues with all outputs when approval allows the batch", async () => {
    const execute = sinon.stub();

    execute.onFirstCall().resolves({ weather: "sunny" });
    execute.onSecondCall().resolves({ news: "quiet" });

    const loggerService = {
      debug: sinon.stub(),
      info: sinon.stub(),
      error: sinon.stub(),
    };
    const runApprovalService = {
      evaluateToolCallBatch: sinon.stub().resolves({ kind: "allow" }),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([]),
    };

    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      loggerService as any,
      { execute } as any,
      runApprovalService as any,
      makeToolInvocationService() as any,
    );

    const createResponsesStream = sinon.stub();

    createResponsesStream.onFirstCall().resolves((async function*() {
      yield {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name: "safe_lookup",
          call_id: "call-1",
          arguments: "{\"query\":\"weather\"}",
        },
      } as any;
      yield {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name: "safe_lookup",
          call_id: "call-2",
          arguments: "{\"query\":\"news\"}",
        },
      } as any;
    })());
    createResponsesStream.onSecondCall().resolves((async function*() {
      yield {
        type: "response.output_text.delta",
        delta: "done",
      } as any;
    })());

    const events = [];

    for await (const event of service.getResponseStream(createResponsesStream, {
      messages: [{ role: "user", content: "look things up" }],
      model: "gpt-5.4",
      userId: "user-1",
      runId: "run-1",
    })) {
      events.push(event);
    }

    sinon.assert.calledTwice(execute);
    sinon.assert.calledTwice(createResponsesStream);
    expect(createResponsesStream.secondCall.args[0].messages.filter((item: any) => item.type === "function_call_output")).to.deep.equal([
      {
        type: "function_call_output",
        call_id: "call-1",
        output: JSON.stringify({ weather: "sunny" }),
      },
      {
        type: "function_call_output",
        call_id: "call-2",
        output: JSON.stringify({ news: "quiet" }),
      },
    ]);
    expect(events.some((event) => event.type === "message.completed")).to.equal(true);
  });

  it("returns a complete failed streaming batch before accepting a corrected call", async () => {
    let failedAttempts = 0;
    const execute = sinon.stub().callsFake(async ({ toolName }) => {
      if (toolName === "first_lookup")
        return { first: true };

      if (toolName === "third_lookup")
        return { third: true };

      if (toolName === "failed_lookup" && failedAttempts++ === 0) {
        throw new Error("private streaming failure");
      }

      return { corrected: true };
    });
    const runApprovalService = {
      evaluateToolCallBatch: sinon.stub().resolves({ kind: "allow" }),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([]),
    };

    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
      { execute } as any,
      runApprovalService as any,
      makeToolInvocationService() as any,
    );

    const createResponsesStream = sinon.stub();

    createResponsesStream.onFirstCall().resolves((async function*() {
      for (const item of [
        {
          type: "function_call",
          name: "first_lookup",
          call_id: "call-1",
          arguments: "{}"
        },
        {
          type: "function_call",
          name: "failed_lookup",
          call_id: "call-2",
          arguments: "{\"invalid\":true}"
        },
        {
          type: "function_call",
          name: "third_lookup",
          call_id: "call-3",
          arguments: "{}"
        },
      ]) {
        yield { type: "response.output_item.done", item } as any;
      }
    })());
    createResponsesStream.onSecondCall().resolves((async function*() {
      yield {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name: "failed_lookup",
          call_id: "call-4",
          arguments: "{\"corrected\":true}",
        },
      } as any;
    })());
    createResponsesStream.onThirdCall().resolves((async function*() {
      yield { type: "response.output_text.delta", delta: "done" } as any;
    })());

    for await (const _event of service.getResponseStream(createResponsesStream, {
      messages: [{ role: "user", content: "look things up" }],
      model: "gpt-5.4",
      userId: "user-1",
      runId: "run-1",
    })) {
      // Drain the canonical continuation turns.
    }

    sinon.assert.callCount(execute, 4);
    sinon.assert.calledThrice(createResponsesStream);
    expect(execute.getCalls().filter((call) => call.args[0].toolName === "first_lookup")).to.have.length(1);
    expect(execute.getCalls().filter((call) => call.args[0].toolName === "third_lookup")).to.have.length(1);

    const secondTurnMessages = createResponsesStream.secondCall.args[0].messages;

    expect(secondTurnMessages.filter((item: any) => item.type === "function_call_output")).to.have.length(3);
    expect(secondTurnMessages.at(-1)).to.deep.equal({
      role: "user",
      content: TOOL_CORRECTION_INSTRUCTION,
    });
    // The same actual streaming correction input must survive a later persisted approval resume.
    const restored = JSON.parse(JSON.stringify(secondTurnMessages));
    expect(decodeOpenAIResponsesCheckpointItems(restored)).to.deep.equal(restored);
    expect(JSON.stringify(secondTurnMessages)).not.to.include("private streaming failure");
    expect(createResponsesStream.thirdCall.args[0].messages).to.deep.include({
      type: "function_call_output",
      call_id: "call-4",
      output: JSON.stringify({ corrected: true }),
    });
  });

  it("allows a final text response after the configured tool-turn limit", async () => {
    const execute = sinon.stub().resolves({ value: 42 });
    const service = new ResponsesApiStreamService(
      makeConfigService(1) as any,
      { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
      { execute } as any,
      { evaluateToolCallBatch: sinon.stub().resolves({ kind: "allow" }) } as any,
      makeToolInvocationService() as any,
    );

    const createResponsesStream = sinon.stub();

    createResponsesStream.onFirstCall().resolves((async function*() {
      yield {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name: "lookup",
          call_id: "call-1",
          arguments: "{}",
        },
      } as any;
    })());
    createResponsesStream.onSecondCall().resolves((async function*() {
      yield { type: "response.output_text.delta", delta: "done" } as any;
    })());

    const events = [];

    for await (const event of service.getResponseStream(createResponsesStream, {
      messages: [{ role: "user", content: "look up the answer" }],
      model: "gpt-5.4",
      userId: "user-1",
    })) {
      events.push(event);
    }

    sinon.assert.calledOnce(execute);
    sinon.assert.calledTwice(createResponsesStream);
    expect(events.some((event) => event.type === "error")).to.equal(false);
    expect(events.at(-1)).to.deep.include({ type: "message.completed" });
  });

  it("rejects a new tool batch beyond the configured tool-turn limit", async () => {
    const execute = sinon.stub().resolves({ value: 42 });
    const service = new ResponsesApiStreamService(
      makeConfigService(1) as any,
      { debug: sinon.stub(), info: sinon.stub(), error: sinon.stub() } as any,
      { execute } as any,
      { evaluateToolCallBatch: sinon.stub().resolves({ kind: "allow" }) } as any,
      makeToolInvocationService() as any,
    );
    const createResponsesStream = sinon.stub().callsFake(async () => (async function*() {
      yield {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name: "lookup",
          call_id: `call-${createResponsesStream.callCount}`,
          arguments: "{}",
        },
      } as any;
    })());

    const events = [];

    for await (const event of service.getResponseStream(createResponsesStream, {
      messages: [{ role: "user", content: "keep looking" }],
      model: "gpt-5.4",
      userId: "user-1",
    })) {
      events.push(event);
    }

    sinon.assert.calledOnce(execute);
    sinon.assert.calledTwice(createResponsesStream);
    expect(events.at(-1)).to.deep.include({
      type: "error",
      code: "tool_round_limit_exceeded",
      retryable: false,
    });
  });

  it("preserves Responses API content arrays in streaming function call outputs", async () => {
    const imageOutput = [
      {
        type: "input_image",
        detail: "high",
        image_url: "data:image/png;base64,abc123",
      }
    ];
    const execute = sinon.stub().resolves(imageOutput);
    const loggerService = {
      debug: sinon.stub(),
      info: sinon.stub(),
      error: sinon.stub(),
    };
    const runApprovalService = {
      evaluateToolCallBatch: sinon.stub().resolves({ kind: "allow" }),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([]),
    };

    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      loggerService as any,
      { execute } as any,
      runApprovalService as any,
      makeToolInvocationService() as any,
    );

    const createResponsesStream = sinon.stub();

    createResponsesStream.onFirstCall().resolves((async function*() {
      yield {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name: "local_agent_take_screenshot",
          call_id: "call-screenshot",
          arguments: "{}",
        },
      } as any;
    })());
    createResponsesStream.onSecondCall().resolves((async function*() {
      yield {
        type: "response.output_text.delta",
        delta: "done",
      } as any;
    })());

    for await (const _event of service.getResponseStream(createResponsesStream, {
      messages: [{ role: "user", content: "take screenshot" }],
      model: "gpt-5.4",
      userId: "user-1",
      runId: "run-1",
    })) {
      // Drain stream.
    }

    const functionCallOutputs = createResponsesStream.secondCall.args[0].messages.filter(
      (item: any) => item.type === "function_call_output",
    );

    expect(functionCallOutputs).to.deep.equal([
      {
        type: "function_call_output",
        call_id: "call-screenshot",
        output: imageOutput,
      }
    ]);
  });

  it("emits commentary as an intermediate assistant message without appending it to the final answer", async () => {
    const execute = sinon.stub().resolves({ value: 42 });
    const loggerService = {
      debug: sinon.stub(),
      info: sinon.stub(),
      error: sinon.stub(),
    };
    const runApprovalService = {
      evaluateToolCallBatch: sinon.stub().resolves({ kind: "allow" }),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([]),
    };

    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      loggerService as any,
      { execute } as any,
      runApprovalService as any,
      makeToolInvocationService() as any,
    );

    const createResponsesStream = sinon.stub();

    createResponsesStream.onFirstCall().resolves((async function*() {
      yield {
        type: "response.output_item.added",
        item: {
          id: "msg-commentary",
          type: "message",
          role: "assistant",
          phase: "commentary",
          content: [],
        },
      } as any;
      yield {
        type: "response.output_text.delta",
        item_id: "msg-commentary",
        delta: "I need to check that.",
      } as any;
      yield {
        type: "response.output_item.done",
        item: {
          id: "msg-commentary",
          type: "message",
          role: "assistant",
          phase: "commentary",
          content: [{ type: "output_text", text: "I need to check that." }],
        },
      } as any;
      yield {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name: "lookup_value",
          call_id: "call-1",
          arguments: "{\"query\":\"answer\"}",
        },
      } as any;
    })());
    createResponsesStream.onSecondCall().resolves((async function*() {
      yield {
        type: "response.output_text.delta",
        delta: "The answer is 42.",
      } as any;
    })());

    const events = [];

    for await (const event of service.getResponseStream(createResponsesStream, {
      messages: [{ role: "user", content: "answer this" }],
      model: "gpt-5.4",
      userId: "user-1",
      runId: "run-1",
    })) {
      events.push(event);
    }

    const commentaryEvent = events.find((event) => event.type === "message.intermediate.completed") as any;
    const commentaryDeltaEvent = events.find((event) => event.type === "message.intermediate.delta") as any;
    const finalEvent = events.find((event) => event.type === "message.completed") as any;

    expect(commentaryDeltaEvent?.delta).to.equal("I need to check that.");
    expect(commentaryDeltaEvent?.contentItemId).to.equal("gaia_intermediate_1");
    expect(commentaryDeltaEvent?.text).to.equal("I need to check that.");
    expect(commentaryEvent?.message.content).to.deep.equal([
      { type: "intermediate_text", contentItemId: "gaia_intermediate_1", text: "I need to check that." },
    ]);
    expect(finalEvent?.message.content).to.deep.equal([
      { type: "intermediate_text", contentItemId: "gaia_intermediate_1", text: "I need to check that." },
      {
        type: "tool_invocation",
        toolInvocationId: "ti-call-1",
        toolId: "lookup_value",
        functionName: "lookup_value",
        status: "completed",
      },
      { type: "text", contentItemId: "gaia_text_1", text: "The answer is 42." },
    ]);
    expect(createResponsesStream.secondCall.args[0].messages).to.deep.include({
      id: "msg-commentary",
      type: "message",
      role: "assistant",
      phase: "commentary",
      content: [{ type: "output_text", text: "I need to check that." }],
    });
  });

  it("preserves interleaved MiniMax items in both the approval checkpoint and the next request", async () => {
    const approvals = { evaluateToolCallBatch: sinon.stub().resolves({ kind: 'allow' }) };
    const config = sinon.createStubInstance(ConfigService);
    config.getNumber.returns(10);
    const service = new ResponsesApiStreamService(
      config,
      sinon.createStubInstance(WinstonLoggerService),
      { execute: sinon.stub().resolves('result') } as unknown as DefaultToolExecutor,
      approvals as unknown as DefaultRunApprovalService,
      makeToolInvocationService() as unknown as DefaultToolInvocationService,
    );
    const model = 'MiniMax-M4';
    const call = (id: string): OpenAI.Responses.ResponseFunctionToolCall => ({
      type: 'function_call', name: 'lookup', arguments: '{}', id: 'fc_' + id, call_id: 'call_' + id,
    });
    const output: OpenAI.Responses.ResponseOutputItem[] = [
      call('first'),
      { type: 'reasoning', id: 'rs1', summary: [], content: [{ type: 'reasoning_text', text: 'Another lookup' }] },
      call('second'),
    ];
    async function* firstRound() {
      for (const [output_index, item] of output.entries()) {
        yield { type: 'response.output_item.done', output_index, item } as OpenAI.Responses.ResponseOutputItemDoneEvent;
      }
      yield {
        type: 'response.completed',
        response: { model, status: 'completed', output },
      } as OpenAI.Responses.ResponseCompletedEvent;
    }
    async function* lastRound() {
      yield { type: 'response.output_text.delta', delta: 'done' } as OpenAI.Responses.ResponseTextDeltaEvent;
    }

    const createStream = sinon.stub();
    createStream.onFirstCall().resolves(miniMaxStream(firstRound(), model));
    createStream.onSecondCall().resolves(lastRound());

    const messages = [{ role: 'user' as const, content: 'Look up both items' }];
    const events = service.getResponseStream(createStream, {
      model: 'minimax/' + model, messages, userId: 'user', runId: 'run',
    }, { replayToolTurn: replayMiniMaxToolTurn });
    for await (const _event of events) { /* drain both rounds */ }

    expect(approvals.evaluateToolCallBatch.firstCall.args[0].continuationDelta).to.deep.equal(output);
    const continued = createStream.secondCall.args[0].messages;
    expect(continued.slice(0, 4)).to.deep.equal([...messages, ...output]);
    expect(continued.slice(4).map((item: { type: string; call_id: string }) => [item.type, item.call_id]))
      .to.deep.equal([['function_call_output', 'call_first'], ['function_call_output', 'call_second']]);
  });

  it("replays reasoning output items when continuing after streaming tool calls", async () => {
    const execute = sinon.stub().resolves({ value: 42 });
    const loggerService = {
      debug: sinon.stub(),
      info: sinon.stub(),
      error: sinon.stub(),
    };
    const runApprovalService = {
      evaluateToolCallBatch: sinon.stub().resolves({ kind: "allow" }),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([]),
    };

    const service = new ResponsesApiStreamService(
      makeConfigService() as any,
      loggerService as any,
      { execute } as any,
      runApprovalService as any,
      makeToolInvocationService() as any,
    );

    const reasoningItem = {
      id: "rs_123",
      type: "reasoning",
      summary: [{ type: "summary_text", text: "Need a lookup." }],
      encrypted_content: "opaque-provider-replay-material",
    };

    const createResponsesStream = sinon.stub();

    createResponsesStream.onFirstCall().resolves((async function*() {
      const summary: OpenAI.Responses.ResponseReasoningSummaryTextDoneEvent = {
        type: "response.reasoning_summary_text.done",
        item_id: "rs_123",
        summary_index: 0,
        output_index: 0,
        sequence_number: 0,
        text: "Need a lookup.",
      };

      yield summary;
      yield { ...summary, sequence_number: 1 };

      yield {
        type: "response.output_item.done",
        item: reasoningItem,
      } as any;
      yield {
        type: "response.output_item.done",
        item: {
          id: "fc_123",
          type: "function_call",
          name: "lookup_value",
          call_id: "call-1",
          arguments: "{\"query\":\"answer\"}",
          status: "completed",
        },
      } as any;
    })());
    createResponsesStream.onSecondCall().resolves((async function*() {
      yield {
        type: "response.output_text.delta",
        delta: "The answer is 42.",
      } as any;
    })());

    const events = [];

    for await (const event of service.getResponseStream(createResponsesStream, {
      messages: [{ role: "user", content: "answer this" }],
      model: "gpt-5.4",
      userId: "user-1",
      runId: "run-1",
    })) {
      events.push(event);
    }

    expect(createResponsesStream.secondCall.args[0].messages).to.deep.include(reasoningItem);
    expect(createResponsesStream.secondCall.args[0].messages).to.deep.include({
      id: "fc_123",
      type: "function_call",
      name: "lookup_value",
      call_id: "call-1",
      arguments: "{\"query\":\"answer\"}",
      status: "completed",
    });
    expect(events.some((event) => event.type === "message.completed")).to.equal(true);
    expect(events.filter(event => event.type === "message.reasoning_text.done")).to.have.length(1);
  });
});
