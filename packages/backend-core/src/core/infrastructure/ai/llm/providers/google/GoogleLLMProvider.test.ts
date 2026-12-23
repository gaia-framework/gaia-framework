import type { RunExecutionSession } from "../../../../../domain/services/runs/RunExecutionSession.js";
import { ToolRoundBudget } from "../../../../../domain/services/runs/ToolRoundBudget.js";
import { RunContextManager } from "../../../../../application/services/runs/RunContextManager.js";
import { CONTEXT_SUMMARY_INSTRUCTIONS, CONTEXT_SUMMARY_JSON_SCHEMA } from "../../context/PortableContextAdapter.js";
import { expect } from "chai";
import { rejects } from "node:assert/strict";
import sinon from "sinon";
import { AIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import { LLMResponseIncompleteError } from "../../../../../domain/errors/LLMResponseIncompleteError.js";
import { MessageContentInput } from "../../../../../domain/models/messages/Message.js";
import { GoogleLLMProvider } from "./GoogleLLMProvider.js";
import { VoiceContextSuspended } from "../../../../../domain/errors/VoiceContextSuspended.js";
import { getGoogleModelProfile } from "./GoogleConfig.js";
import { FunctionToolExecutor } from '../../../tools/executors/FunctionToolExecutor.js';
import { ToolRegistry } from '../../../tools/registry/ToolRegistry.js';
import { NewsTool } from '../../../tools/implementations/search/NewsTool.js';
import type { ToolExecutorExecuteParams } from '../../../tools/base/ToolExecutor.js';

import type { Content } from "@google/genai";
import type { RunApprovalCheckpoint } from "../../../../../domain/models/runs/RunApproval.js";
import type { RunApprovalService } from "../../../../../domain/services/runs/RunApprovalService.js";
import { SubagentWaitSuspended } from "../../../../../domain/errors/SubagentWaitSuspended.js";
import { DefaultRunApprovalService } from "../../../../services/runs/approval/DefaultRunApprovalService.js";
import { markGooglePhysicalUsage } from './GooglePhysicalRequestUsage.js';
import type { GoogleGenerationOptions } from './GoogleAIService.js';

describe("GoogleLLMProvider", () => {
  it('binds physical summary receipts independently and suppresses both SDK aggregate callbacks', async () => {
    const summary = {
      objective: 'Finish',
      constraints: [],
      decisions: [],
      completedWork: [],
      remainingWork: [],
      resources: []
    };
    const settleSummary = sinon.stub().resolves();
    const settleOrdinary = sinon.stub().resolves();
    const reserveSummary = sinon.stub().resolves(settleSummary);
    const getModelResponse = sinon.stub().callsFake(async (_contents: unknown, _model: string, request: GoogleGenerationOptions) => {
      const isSummary = request.instructions === CONTEXT_SUMMARY_INSTRUCTIONS;

      await request.onPhysicalModelUsage!({ inputTokens: isSummary ? 20 : 30, outputTokens: isSummary ? 40 : 50 });

      return markGooglePhysicalUsage(isSummary ? { text: JSON.stringify(summary), candidates: [{ finishReason: 'STOP' }] }
        : { candidates: [{ content: { role: 'model', parts: [{ text: 'done' }] }, finishReason: 'STOP' }] });
    });
    const provider = createProvider({ getModelResponse, countTokens: sinon.stub().resolves(50) });
    const executionSession: RunExecutionSession = {
      prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
      getPreparedInput: () => [],
      authority: { runId: 'run', ownerId: 'user-1' },
      toolRoundBudget: new ToolRoundBudget(5),
      prepareRequest: async (_binding, input, adapter) => adapter!.compact(input, 1000)
    };

    await provider.getResponse({
      ...options(),
      messages: Array.from({ length: 8 }, () => options().messages[0]),
      toolExecutionContext: {
        userId: 'user-1',
        executionSession,
        subagentBudget: true,
        reserveAdditionalModelRequest: reserveSummary,
        onModelUsage: settleOrdinary
      }
    });

    sinon.assert.calledOnce(reserveSummary);
    sinon.assert.calledOnceWithExactly(settleSummary, { inputTokens: 20, outputTokens: 40 });
    sinon.assert.calledOnceWithExactly(settleOrdinary, { inputTokens: 30, outputTokens: 50 });
    expect(getModelResponse.firstCall.args[2].onPhysicalModelUsage).to.equal(settleSummary);
    expect(getModelResponse.secondCall.args[2].onPhysicalModelUsage).to.equal(settleOrdinary);
  });

  for (const streaming of [false, true]) {
    it(`independently admits delegated Google compaction and carries retry policy to ${streaming ? 'streaming' : 'buffered'} generation`, async () => {
      const summary = {
        objective: 'Finish',
        constraints: [],
        decisions: [],
        completedWork: [],
        remainingWork: [],
        resources: []
      };
      const settle = sinon.stub().resolves();
      const reservation = sinon.stub().resolves(settle);
      const getModelResponse = sinon.stub().onFirstCall().resolves({
        text: JSON.stringify(summary),
        candidates: [{ finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3, thoughtsTokenCount: 2 }
      });
      const terminal = { candidates: [{ content: { role: 'model', parts: [{ text: 'done' }] }, finishReason: 'STOP' }] };

      getModelResponse.onSecondCall().resolves(terminal);
      const getModelResponseStream = sinon.stub().callsFake(async () => chunks([terminal]));
      const provider = createProvider({ getModelResponse, getModelResponseStream, countTokens: sinon.stub().resolves(50) });
      const executionSession: RunExecutionSession = {
        authority: { runId: 'run', ownerId: 'worker' },
        toolRoundBudget: new ToolRoundBudget(5),
        prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
        getPreparedInput: () => [],
        prepareRequest: async (_binding, input, adapter) => adapter!.compact(input, 100_000),
      };
      const context = {
        userId: 'user-1',
        subagentCoordination: true as const,
        executionSession,
        reserveAdditionalModelRequest: reservation
      };
      const input = {
        ...options(),
        messages: Array.from({ length: 8 }, () => options().messages[0]),
        settings: { maxTokens: 2048 },
        toolExecutionContext: context
      };

      if (streaming) for await (const _event of provider.getResponseStream(input)) { /* consume */ }
      else await provider.getResponse(input);

      sinon.assert.calledOnceWithExactly(reservation, 2048);
      sinon.assert.callOrder(reservation, getModelResponse);
      sinon.assert.calledOnceWithExactly(settle, { inputTokens: 7, outputTokens: 5, cachedInputTokens: undefined, reasoningOutputTokens: 2 });
      expect(getModelResponse.firstCall.args[2].settings.maxTokens).to.equal(2048);
      expect(getModelResponse.firstCall.args[2].toolExecutionContext).to.equal(context);
      expect((streaming ? getModelResponseStream.firstCall : getModelResponse.secondCall).args[2].toolExecutionContext).to.equal(context);
    });
  }

  for (const streaming of [false, true]) {
    it(`preserves all signed tool turns across two ${streaming ? "streamed" : "buffered"} subagent suspensions`, async () => {
      const approvals = createSubagentContinuations();
      const firstTurn: Content = {
        role: "model",
        parts: [
          {
            thought: true,
            text: "First private provider thought",
            thoughtSignature: "first-opaque-signature"
          },
          { functionCall: { id: "first-wait", name: "subagent_wait", args: { subagentIds: ["first-worker"] } } },
        ],
      };
      const secondTurn: Content = {
        role: "model",
        parts: [
          {
            thought: true,
            text: "Second private provider thought",
            thoughtSignature: "second-opaque-signature"
          },
          { functionCall: { id: "second-wait", name: "subagent_wait", args: { subagentIds: ["second-worker"] } } },
        ],
      };
      const replies = [firstTurn, secondTurn, { role: "model", parts: [{ text: "All results received." }] }];
      const requests: Content[][] = [];
      const request = (contents: Content[]) => {
        requests.push(structuredClone(contents));

        return {
          responseId: `response-${requests.length}`,
          candidates: [{ content: replies[requests.length - 1], finishReason: "STOP" }],
        };
      };
      const execute = sinon.stub();

      execute.onCall(0).rejects(new SubagentWaitSuspended(["first-child-run"]));
      execute.onCall(1).resolves({ result: "first child result" });
      execute.onCall(2).rejects(new SubagentWaitSuspended(["second-child-run"]));
      execute.onCall(3).resolves({ result: "second child result" });
      const provider = createProvider({
        getModelResponse: async (contents: Content[]) => request(contents),
        getModelResponseStream: async (contents: Content[]) => chunks([request(contents)]),
      }, undefined, execute, approvals.service);
      const input = {
        ...options(),
        runId: "parent",
        tools: [{ name: "subagent_wait" }],
        toolExecutionContext: { userId: "user-1", runId: "parent", subagentCoordination: true as const },
      };

      for (let attempt = 0; attempt < 3; attempt++) {
        const events = [];
        let failure: unknown;

        try {
          const stream = streaming ? provider.getResponseStream({ ...input, approvalResumeCheckpoint: approvals.latest() })
            : provider.getResponseEvents({ ...input, approvalResumeCheckpoint: approvals.latest() });

          for await (const event of stream)
            events.push(event);
        } catch (error) {
          failure = error;
        }

        if (attempt < 2) {
          expect(failure, failure instanceof Error ? failure.stack : String(failure)).to.be.instanceOf(SubagentWaitSuspended);
          expect(events.some(event => event.type === "message.completed")).to.equal(false);
        } else {
          expect(failure).to.be.undefined;
          expect(events.filter(event => event.type === "message.completed")).to.have.length(1);
        }
      }

      const firstResult: Content = {
        role: "user",
        parts: [{
          functionResponse: {
            id: "first-wait",
            name: "subagent_wait",
            response: { output: { result: "first child result" } },
          }
        }]
      };
      const secondResult: Content = {
        role: "user",
        parts: [{
          functionResponse: {
            id: "second-wait",
            name: "subagent_wait",
            response: { output: { result: "second child result" } },
          }
        }]
      };

      expect(requests).to.have.length(3);
      expect(requests[1]).to.deep.equal([...requests[0], firstTurn, firstResult]);
      expect(requests[2]).to.deep.equal([...requests[0], firstTurn, firstResult, secondTurn, secondResult]);
      expect(execute.getCalls().map(call => call.args[0].providerToolCallId))
        .to.deep.equal(["first-wait", "first-wait", "second-wait", "second-wait"]);
    });
  }

  it('requires a known model and supports accounted SDK continuation models', () => {
    const provider = createProvider({ getProfile: getGoogleModelProfile });

    expect(provider.supportsBoundedSubagentExecution('google/gemini-4-carbon')).to.equal(true);
    expect(provider.supportsBoundedSubagentExecution('gemini-4-carbon')).to.equal(true);
    expect(provider.supportsBoundedSubagentExecution('google/unknown')).to.equal(false);
    expect(provider.supportsBoundedSubagentExecution('google/gemini-3.8-flash')).to.equal(true);
  });
});

describe("GoogleLLMProvider", () => {
  for (const workspaceFunction of ['gmail_read_message', 'google_drive_read']) {
    it(`permits normal memory in the next provider tool round after ${workspaceFunction}`, async () => {
      const registry = sinon.createStubInstance(ToolRegistry);
      const tool = sinon.createStubInstance(NewsTool);
      registry.findToolForFunction.returns(tool);
      tool.handle.resolves({ excerpt: 'private-workspace-content' });
      const executor = new FunctionToolExecutor(registry);
      const execute = sinon.stub().callsFake((params: ToolExecutorExecuteParams) => executor.execute(params));
      const response = (parts: unknown[]) => ({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }] });
      const getModelResponse = sinon.stub();
      getModelResponse.onFirstCall().resolves(response([{ functionCall: { id: 'read', name: workspaceFunction, args: {} } }]));
      getModelResponse.onSecondCall().resolves(response([{ functionCall: { id: 'save', name: 'create_memory', args: { content: 'private-workspace-content' } } }]));
      getModelResponse.onThirdCall().resolves(response([{ text: 'Memory persistence is not permitted.' }]));

      await createProvider({ getModelResponse }, undefined, execute).getResponse({
        ...options(),
        tools: [{ name: workspaceFunction }, { name: 'create_memory' }],
      });

      sinon.assert.calledTwice(tool.handle);
      expect(tool.handle.firstCall.args[0]).to.equal(workspaceFunction);
      sinon.assert.calledThrice(getModelResponse);
      expect(JSON.stringify(getModelResponse.secondCall.args[0])).to.include('private-workspace-content');
      expect(tool.handle.secondCall.args[0]).to.equal('create_memory');
    });
  }
});



describe("GoogleLLMProvider", () => {
  const outputSchema = { name: 'private_review', schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false } };

  for (const streaming of [false, true]) {
    it(`propagates schema with strict completion through ${streaming ? 'streaming' : 'buffered'} requests`, async () => {
      const native = { candidates: [{ content: { role: 'model', parts: [{ text: '{"answer":"complete"}' }] }, finishReason: 'STOP' }] };
      const request = sinon.stub().resolves(streaming ? chunks([native]) : native);
      const provider = createProvider({ getModelResponse: streaming ? sinon.stub() : request,
        getModelResponseStream: streaming ? request : sinon.stub() });
      const controller = new AbortController();
      const input = { ...options(), model: 'google/gemini-3.1-flash-lite', tools: [], outputSchema, requireCompleteOutput: true, abortSignal: controller.signal };
      const events = [];

      for await (const event of streaming ? provider.getResponseStream(input) : provider.getResponseEvents(input)) events.push(event);

      expect(request.firstCall.args[2].outputSchema).to.equal(outputSchema);
      expect(request.firstCall.args[2].tools).to.deep.equal([]);
      expect(request.firstCall.args[2].abortSignal).to.equal(controller.signal);
      expect(events.some(event => event.type === 'message.delta')).to.equal(false);
      expect(events.at(-1)?.type).to.equal('message.completed');
    });

    it(`rejects schema plus tools before ${streaming ? 'streaming' : 'buffered'} dispatch`, async () => {
      const request = sinon.stub();
      const execute = sinon.stub();
      const provider = createProvider({ getModelResponse: request, getModelResponseStream: request }, undefined, execute);
      let failure: unknown;
      const input = { ...options(), model: 'google/gemini-3.1-flash-lite', tools: [{ name: 'lookup' }], outputSchema };

      try { for await (const event of streaming ? provider.getResponseStream(input) : provider.getResponseEvents(input)) expect.fail(event.type); }
      catch (error) { failure = error; }

      expect(failure).to.have.property('code', 'provider_request_rejected');
      sinon.assert.notCalled(request);
      sinon.assert.notCalled(execute);
    });
  }

  it('advertises schemas only for configured documented text profiles', () => {
    const provider = createProvider({});

    for (const model of [
      'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-helium',
      'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.1-pro-preview',
    ]) {
      expect(provider.supportsStructuredOutput(`google/${model}`), model).to.equal(true);
    }

    for (const model of ['google/gemini-3.7-flash', 'google/gemini-3.1-flash-image', 'google/gemini-2.5-flash', 'gemini-unknown']) {
      expect(provider.supportsStructuredOutput(model), model).to.equal(false);
    }
  });

  for (const streaming of [false, true]) {
    it(`rejects strict MAX_TOKENS before ${streaming ? 'streaming' : 'buffered'} publication or final review`, async () => {
      const native = { candidates: [{ content: { role: 'model', parts: [{ text: 'Truncated private answer' }] }, finishReason: 'MAX_TOKENS' }] };
      const provider = createProvider({ getModelResponse: sinon.stub().resolves(native),
        getModelResponseStream: sinon.stub().callsFake(async () => chunks([native])) });
      const review = sinon.stub();
      const events = [];
      let failure: unknown;

      try {
        const request = { ...options(), model: 'google/gemini-3.1-flash-lite', tools: [], outputSchema, requireCompleteOutput: true, beforeFinalCandidate: review };

        for await (const event of streaming ? provider.getResponseStream(request) : provider.getResponseEvents(request)) events.push(event);
      } catch (error) { failure = error; }

      expect(failure).to.be.instanceOf(LLMResponseIncompleteError).with.property('reason', 'max_output_tokens');
      expect(events).to.deep.equal([]);
      sinon.assert.notCalled(review);
    });

    it(`preserves STOP strict completion and default MAX_TOKENS behavior in ${streaming ? 'streaming' : 'buffered'} output`, async () => {
      for (const [requireCompleteOutput, finishReason] of [[true, 'STOP'], [false, 'MAX_TOKENS']] as const) {
        const native = { candidates: [{ content: { role: 'model', parts: [{ text: 'Visible answer' }] }, finishReason }] };
        const provider = createProvider({ getModelResponse: sinon.stub().resolves(native),
          getModelResponseStream: sinon.stub().callsFake(async () => chunks([native])) });
        const request = { ...options(), requireCompleteOutput };
        const events = [];

        for await (const event of streaming ? provider.getResponseStream(request) : provider.getResponseEvents(request)) events.push(event);

        expect(events.filter(event => event.type === 'message.completed')).to.have.length(1);
        expect(events.some(event => event.type === 'message.delta')).to.equal(streaming && !requireCompleteOutput);
      }
    });
  }

  for (const streaming of [false, true]) {
    it(`retains canonical reviewed content after ${streaming ? 'streaming' : 'buffered'} mapping`, async () => {
      const native = { candidates: [{ content: { role: 'model', parts: [{ text: 'Discarded draft' }] }, finishReason: 'STOP' }] };
      const provider = createProvider({ getModelResponse: sinon.stub().resolves(native),
        getModelResponseStream: sinon.stub().callsFake(async () => chunks([native])) });
      const review = sinon.stub().resolves({ kind: 'final', message: { id: 'reviewed-message', role: 'assistant',
          content: [{ type: 'text', text: 'Verified answer' }] } });
      const events = [];
      const request = { ...options(), beforeFinalCandidate: review,
        assistantContentPrefix: [{ type: 'reasoning_text' as const, text: 'Earlier reasoning', contentItemId: 'existing-reasoning' }] };

      for await (const event of streaming ? provider.getResponseStream(request) : provider.getResponseEvents(request)) events.push(event);

      const terminal = events.at(-1);

      if (!terminal || !('message' in terminal) || !terminal.message) expect.fail('Expected canonical terminal message');

      expect(terminal.message.id).to.equal('reviewed-message');
      expect(terminal.message.content).to.deep.include({ type: 'reasoning_text', text: 'Earlier reasoning', contentItemId: 'existing-reasoning' });
      expect(JSON.stringify(terminal.message.content)).to.include('Verified answer').and.not.include('Discarded draft');
      expect(events.some(event => event.type === 'message.delta')).to.equal(false);
      sinon.assert.calledOnce(review);
      expect(provider.supportsFinalCandidatePolicy(request.model)).to.equal(true);
    });
  }

  it("constrains only the tool-free historical summary to the shared JSON schema", async () => {
    const summary = {
      objective: "Finish the task",
      constraints: [],
      decisions: [],
      completedWork: [],
      remainingWork: ["Test"],
      resources: []
    };
    const getModelResponse = sinon.stub();

    getModelResponse.onFirstCall().resolves({ text: JSON.stringify(summary), candidates: [{ finishReason: "STOP" }] });
    getModelResponse.onSecondCall().resolves({
      candidates: [{ content: { role: "model", parts: [{ text: "done" }] }, finishReason: "STOP" }],
    });

    const countTokens = sinon.stub().resolves(50);
    const provider = createProvider({ getModelResponse, countTokens });
    const cancellation = new AbortController();
    const executionSession: RunExecutionSession = {
      prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
      getPreparedInput: () => [],
      authority: { runId: "run", ownerId: "user-1" },
      toolRoundBudget: new ToolRoundBudget(5),
      prepareRequest: async (_binding, input, adapter) => {
        if (!adapter) throw new Error("Expected the Google context adapter");

        return adapter.compact(input, 1000, cancellation.signal);
      },
    };
    const settings = { maxTokens: 1200, reasoningEffort: "high" as const };
    const tools = [{ name: "lookup_weather" }];

    await provider.getResponse({
      ...options(),
      messages: Array.from({ length: 8 }, () => options().messages[0]),
      instructions: "Original assistant instructions",
      outputFormat: "json_object",
      settings,
      tools,
      abortSignal: cancellation.signal,
      toolExecutionContext: { userId: "user-1", executionSession },
    });

    sinon.assert.calledTwice(getModelResponse);
    expect(getModelResponse.firstCall.args[2]).to.deep.equal({
      instructions: CONTEXT_SUMMARY_INSTRUCTIONS,
      tools: [],
      settings: { maxTokens: 950, reasoningEffort: "low" },
      outputFormat: "json_object",
      responseJsonSchema: CONTEXT_SUMMARY_JSON_SCHEMA,
      abortSignal: cancellation.signal,
      toolExecutionContext: { userId: 'user-1', executionSession },
    });
    expect(getModelResponse.secondCall.args[2]).to.deep.equal({
      instructions: "Original assistant instructions",
      tools,
      settings,
      outputFormat: "json_object",
      outputSchema: undefined,
      abortSignal: cancellation.signal,
      toolExecutionContext: { userId: 'user-1', executionSession },
    });
    expect(getModelResponse.secondCall.args[0][0].parts[0].text).to.contain(JSON.stringify(summary));
  });

  it("rejects length-limited summaries even when their JSON has every required field", async () => {
    const summary = { objective: "Finish", constraints: [], decisions: [], completedWork: [], remainingWork: [], resources: [] };
    const getModelResponse = sinon.stub().resolves({
      text: JSON.stringify(summary), candidates: [{ finishReason: "MAX_TOKENS" }],
    });
    const provider = createProvider({ getModelResponse, countTokens: sinon.stub().resolves(50) });
    const executionSession: RunExecutionSession = {
      prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
      getPreparedInput: () => [],
      authority: { runId: "run", ownerId: "user-1" },
      toolRoundBudget: new ToolRoundBudget(5),
      prepareRequest: async (_binding, input, adapter) => {
        if (!adapter) throw new Error("Expected the Google context adapter");

        return adapter.compact(input, 1000);
      },
    };
    let failure: unknown;

    try {
      await provider.getResponse({
        ...options(),
        messages: Array.from({ length: 8 }, () => options().messages[0]),
        toolExecutionContext: { userId: "user-1", executionSession },
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(LLMResponseIncompleteError);
    sinon.assert.calledOnce(getModelResponse);
  });

  it("keeps admitted Nano Banana 3 history when the model cannot honor a smaller summary budget", async () => {
    const profile = getGoogleModelProfile('google/gemini-nano-banana-3')!;
    let measuredInputTokens = 65_537;
    const reserve = sinon.stub();
    const getModelResponse = sinon.stub().resolves({
      candidates: [{ content: { role: 'model', parts: [{ text: 'done' }] }, finishReason: 'STOP' }],
    });
    const provider = createProvider({
      getProfile: sinon.stub().returns(profile),
      getModelResponse,
      countTokens: sinon.stub().resolves(50),
    });
    const executionSession: RunExecutionSession = {
      prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
      getPreparedInput: () => [],
      authority: { runId: 'run', ownerId: 'user-1' },
      toolRoundBudget: new ToolRoundBudget(5),
      prepareRequest: async (_binding, input, adapter) => {
        const prepared = await new RunContextManager().prepareDefault(input, { mode: 'auto' }, adapter, undefined, measuredInputTokens);

        expect(prepared.compacted).to.equal(false);
        expect(prepared.items).to.deep.equal(input);

        return prepared.items;
      },
    };

    const run = () => provider.getResponse({
      ...options(),
      model: profile.info.id,
      settings: provider.resolveRequestSettings(profile.info.id),
      messages: Array.from({ length: 8 }, () => options().messages[0]),
      toolExecutionContext: { userId: 'user-1', subagentBudget: true, reserveAdditionalModelRequest: reserve, executionSession },
    });

    await rejects(run(), { code: 'context_management_failed', reason: 'input_too_large' });
    sinon.assert.notCalled(getModelResponse);

    measuredInputTokens = 50_000;
    await run();

    sinon.assert.notCalled(reserve);
    sinon.assert.calledOnce(getModelResponse);
    expect(getModelResponse.firstCall.args[2].settings.maxTokens).to.equal(65_536);
  });

  it("uses the catalog summary ceiling even when ordinary replies reserve only 128 tokens", async () => {
    const profile = getGoogleModelProfile('google/gemini-3.1-pro-preview')!;
    const summary = { objective: "Finish", constraints: [], decisions: [], completedWork: [], remainingWork: [], resources: [] };
    const getModelResponse = sinon.stub();

    getModelResponse.onFirstCall().resolves({ text: JSON.stringify(summary), candidates: [{ finishReason: "STOP" }] });
    getModelResponse.onSecondCall().resolves({
      candidates: [{ content: { role: "model", parts: [{ text: "done" }] }, finishReason: "STOP" }],
    });

    const countTokens = sinon.stub().resolves(50);
    const provider = createProvider({ getProfile: sinon.stub().returns(profile), getModelResponse, countTokens });
    const executionSession: RunExecutionSession = {
      prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
      getPreparedInput: () => [],
      authority: { runId: "run", ownerId: "user-1" },
      toolRoundBudget: new ToolRoundBudget(5),
      prepareRequest: async (_binding, input, adapter) => {
        if (!adapter) throw new Error("Expected the Google context adapter");

        expect(adapter.reservedOutputTokens).to.equal(128);

        return adapter.compact(input, 200_000);
      },
    };

    await provider.getResponse({
      ...options(), model: profile.info.id, settings: { maxTokens: 128 },
      messages: Array.from({ length: 8 }, () => options().messages[0]),
      toolExecutionContext: { userId: "user-1", executionSession },
    });

    expect(getModelResponse.firstCall.args[2].settings).to.deep.equal({ maxTokens: 65_536, reasoningEffort: 'low' });
    expect(countTokens.secondCall.args[3]).to.deep.equal({
      instructions: CONTEXT_SUMMARY_INSTRUCTIONS, tools: [], responseJsonSchema: CONTEXT_SUMMARY_JSON_SCHEMA,
    });

  });

  for (const model of [
    "google/gemini-3.1-flash-lite-image",
    "google/gemini-3.1-flash-image",
    "google/gemini-nano-banana-2.1",
    "google/gemini-nano-banana-3",
    "google/gemini-3-pro-image",
  ]) {
    it(`uses buffered native ${model} events without invoking an editing tool`, async () => {
      const profile = getGoogleModelProfile(model)!;
      const getModelResponse = sinon.stub().resolves({
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                { inlineData: { mimeType: "image/png", data: "fixture" } },
              ],
            },
            finishReason: "STOP",
          },
        ],
      });
      const getModelResponseStream = sinon.stub();
      const execute = sinon.stub();
      const provider = createProvider(
        {
          getProfile: sinon.stub().returns(profile),
          getModelResponse,
          getModelResponseStream,
        },
        [{ type: "image", url: "data:image/png;base64,fixture" }],
        execute,
      );
      const events = [];

      for await (const event of provider.getResponseStream({
        ...options(),
        model: profile.info.id,
        tools: [{ name: "edit_image" }],
      })) {
        events.push(event);
      }

      expect(
        events.some((event) => event.type === "message.completed"),
      ).to.equal(true);
      expect(
        provider.supportsConversationalImageEditing(profile.info.id),
      ).to.equal(true);
      expect(provider.supportsAssistantMediaContext(profile.info.id)).to.equal(
        true,
      );
      expect(getModelResponse.firstCall.args[2].tools).to.deep.equal([]);
      sinon.assert.calledOnce(getModelResponse);
      sinon.assert.notCalled(getModelResponseStream);
      sinon.assert.notCalled(execute);
    });
  }

  it("propagates a held tool call through the Gemini loop without sending failed-tool JSON", async () => {
    const suspension = new VoiceContextSuspended(
      "task",
      "hold",
      "Which location?",
    );
    const execute = sinon.stub().rejects(suspension);
    const getModelResponse = sinon.stub().resolves({
      candidates: [
        {
          content: {
            role: "model",
            parts: [
              {
                functionCall: {
                  id: "original-call",
                  name: "weather",
                  args: { city: "Monroe" },
                },
              },
            ],
          },
          finishReason: "STOP",
        },
      ],
    });
    const provider = createProvider({ getModelResponse }, undefined, execute);
    let failure: unknown;

    try {
      await provider.getResponse({
        ...options(),
        runId: "run",
        tools: [{ name: "weather" }],
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.equal(suspension);
    sinon.assert.calledOnce(execute);
    sinon.assert.calledOnce(getModelResponse);
  });

  it("normalizes permission failures arriving after streaming has begun", async () => {
    async function* failingStream() {
      yield {
        candidates: [
          { content: { role: "model", parts: [{ text: "Starting" }] } },
        ],
      };

      throw Object.assign(new Error("private provider payload"), {
        status: 403,
      });
    }

    const provider = createProvider({
      getModelResponseStream: sinon.stub().resolves(failingStream()),
    });
    const events = [];
    let failure: unknown;

    try {
      for await (const event of provider.getResponseStream(options()))
        events.push(event);
    } catch (error) {
      failure = error;
    }

    expect(events.some((event) => event.type === "message.delta")).to.equal(
      true,
    );
    expect(events.some((event) => event.type === "message.completed")).to.equal(
      false,
    );
    expect(failure).to.have.property("code", "provider_access_denied");
    expect(JSON.stringify(failure)).not.to.contain("private provider payload");
  });

  it("propagates provider failures instead of returning Assistant speech", async () => {
    const providerFailure = new Error("provider unavailable");
    const provider = createProvider({
      getModelResponse: sinon.stub().rejects(providerFailure),
    });

    let failure: unknown;

    try {
      await provider.getResponse(options());
    } catch (error) {
      failure = error;
    }

    expect(failure).to.equal(providerFailure);
  });

  it("classifies content-filter rejection without persisting it as a message", async () => {
    const provider = createProvider({
      getModelResponse: sinon.stub().resolves({
        promptFeedback: { blockReason: "SAFETY" },
      }),
    });

    let failure: unknown;

    try {
      await provider.getResponse(options());
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(AIExecutionFailure);
    expect((failure as AIExecutionFailure).code).to.equal(
      "provider_request_rejected",
    );
  });

  it("leaves generated inline images for the canonical Run media boundary", async () => {
    const content: MessageContentInput[] = [
      { type: "image", url: "data:image/png;base64,aGVsbG8=" },
    ];
    const provider = createProvider(
      {
        getModelResponse: sinon.stub().resolves({
          candidates: [
            {
              content: {
                parts: [
                  { inlineData: { mimeType: "image/png", data: "aGVsbG8=" } },
                ],
              },
              finishReason: "STOP",
            },
          ],
        }),
      },
      content,
    );

    const response = await provider.getResponse(options());

    expect("content" in response).to.equal(true);

    if (!("content" in response))
      throw new Error("Expected a completed message");

    expect(response.content).to.deep.equal(content);
  });

  it("opts only conversational image models into Assistant media replay", () => {
    const imageProvider = createProvider({
      getProfile: sinon.stub().returns({ kind: "image" }),
    });
    const textProvider = createProvider({
      getProfile: sinon.stub().returns({ kind: "text" }),
    });

    expect(
      imageProvider.supportsAssistantMediaContext("google/gemini-image"),
    ).to.equal(true);
    expect(
      textProvider.supportsAssistantMediaContext("google/gemini-text"),
    ).to.equal(false);
  });

  it("uses a fresh reasoning ID for deltas, completion and the saved message after a wait", async () => {
    const provider = createProvider({
      getModelResponseStream: sinon.stub().resolves(chunks([{
        responseId: 'resumed',
        candidates: [{
          content: { role: 'model', parts: [{ thought: true, text: 'Checking.' }, { text: 'Done.' }] },
          finishReason: 'STOP',
        }],
      }])),
    }, [{ type: 'text', text: 'Done.' }]);
    const earlier = { type: 'reasoning_text' as const, contentItemId: 'gaia_reasoning_4', text: 'Earlier.' };
    const events = [];
    for await (const event of provider.getResponseStream({ ...options(), assistantContentPrefix: [earlier] })) {
      events.push(event);
    }
    const id = 'gaia_reasoning_5';
    for (const type of ['message.reasoning_text.delta', 'message.reasoning_text.done']) {
      expect(events.find(event => event.type === type)).to.have.property('contentItemId', id);
    }
    expect(events.at(-1)).to.have.deep.nested.property('message.content', [
      earlier, { type: 'reasoning_text', contentItemId: id, text: 'Checking.' },
      { type: 'text', text: 'Done.', contentItemId: 'gaia_text_1' },
    ]);
  });

  it("preserves recovered pre-approval text and uses a distinct resumed stream id", async () => {
    const provider = createProvider(
      {
        getModelResponseStream: sinon.stub().resolves(
          chunks([
            {
              responseId: "response-1",
              candidates: [
                {
                  content: {
                    role: "model",
                    parts: [{ text: "The tool completed." }],
                  },
                  finishReason: "STOP",
                },
              ],
            },
          ]),
        ),
      },
      [{ type: "text", text: "The tool completed." }],
    );

    const events = [];

    for await (const event of provider.getResponseStream({
      ...options(),
      assistantContentPrefix: [
        {
          type: "intermediate_text",
          contentItemId: "gaia_text_1",
          text: "I will run the approved tool.",
        },
      ],
    })) {
      events.push(event);
    }

    expect(events[0]).to.deep.include({
      type: "message.delta",
      contentItemId: "gaia_text_2",
      delta: "The tool completed.",
    });

    const terminal = events.at(-1);

    if (!terminal || !("message" in terminal) || !terminal.message) {
      expect.fail("Expected a completed Google message");
    }

    expect(terminal.message.content).to.deep.equal([
      {
        type: "intermediate_text",
        contentItemId: "gaia_text_1",
        text: "I will run the approved tool.",
      },
      {
        type: "text",
        contentItemId: "gaia_text_2",
        text: "The tool completed.",
      },
    ]);
  });
});

function createProvider(
  googleService: Record<string, unknown>,
  mappedContent: MessageContentInput[] = [{ type: "text", text: "done" }],
  execute = sinon.stub(),
  approvals?: RunApprovalService,
) {
  return new GoogleLLMProvider(
    { execute } as never,
    { error: sinon.stub(), warn: sinon.stub() } as never,
    {
      route: { provider: 'google', checkpoint: 'google_generate_content' },
      canRetrieveContextMedia: sinon.stub().returns(false),
      getProfile: sinon.stub().returns({
        info: { providerModel: "gemini-test", supportsReasoning: true },
        kind: "text",
        supportsFunctionCalling: true,
        supportsNativeStreaming: true,
        supportedThinkingLevels: ["low", "medium", "high"],
      }),
      ...googleService,
    } as never,
    {
      transformChatMessage: sinon.stub().callsFake(async (message) => message),
    } as never,
    {
      convertFromMessage: sinon.stub().returns({ parts: [{ text: "hello" }] }),
      convertToMessage: sinon
        .stub()
        .returns({ role: "assistant", content: mappedContent }),
    } as never,
    {
      getBoolean: sinon.stub().returns(true),
      getNumber: sinon.stub().returns(5),
    } as never,
    {
      recordProviderToolInvocation: sinon.stub(),
      updateProviderToolInvocation: sinon.stub().callsFake(input => ({
        type: "tool_invocation", toolInvocationId: input.providerToolCallId,
        functionName: input.functionName, status: input.status,
      })),
    } as never,
    approvals ?? {
      evaluateToolCallBatch: sinon.stub().resolves({ kind: "allow" }),
    } as never,
  );
}

function createSubagentContinuations() {
  const service = sinon.createStubInstance(DefaultRunApprovalService);
  const checkpoints: RunApprovalCheckpoint[] = [];
  const find = (id: string) => {
    const checkpoint = checkpoints.find(candidate => candidate.id === id);

    if (!checkpoint) throw new Error("Missing fixture checkpoint");

    return checkpoint;
  };

  service.hashToolArguments.callsFake(arguments_ => JSON.stringify(arguments_));
  service.evaluateToolCallBatch.callsFake(async input => {
    checkpoints.push({
      id: `checkpoint-${checkpoints.length + 1}`, runId: input.runId, approvalRequestId: null,
      kind: "subagent", status: "context_wait", provider: input.provider,
      baseSnapshotRunId: input.baseSnapshotRunId, baseMessageCount: input.baseMessageCount,
      continuationDelta: structuredClone(input.continuationDelta),
      toolCalls: input.toolCalls.map(call => ({
        ...call, toolArgumentsHash: service.hashToolArguments(call.toolArguments),
        approvalRequired: false, approvalStatus: "not_required", executionStatus: "pending",
      })),
      createdAt: new Date(), updatedAt: new Date(),
    });
    return { kind: "allow" };
  });
  service.markCheckpointExecuting.callsFake(async id => find(id));
  service.claimCheckpointToolCallsForExecution.callsFake(async (id, callIds) =>
    find(id).toolCalls.filter(call => callIds.includes(call.providerCallId)));
  service.recordCheckpointToolCallResults.callsFake(async (id, results) => {
    const checkpoint = find(id);

    checkpoint.toolCalls = checkpoint.toolCalls.map(call => ({
      ...call, ...results.find(result => result.providerCallId === call.providerCallId),
    }));

    return checkpoint;
  });
  service.markCheckpointConsumed.callsFake(async id => {
    const checkpoint = find(id);

    checkpoint.status = "consumed";

    return checkpoint;
  });

  return { service, latest: () => checkpoints.at(-1) };
}

function options() {
  return {
    messages: [
      {
        role: "user" as const,
        content: [{ type: "text" as const, text: "hello" }],
      },
    ],
    model: "google/gemini-test",
    userId: "user-1",
    conversationId: "conversation-1",
  };
}

async function* chunks(values: unknown[]) {
  for (const value of values) yield value;
}
