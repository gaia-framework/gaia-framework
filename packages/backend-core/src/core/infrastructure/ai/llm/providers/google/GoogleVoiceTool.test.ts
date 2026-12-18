import { strict as assert } from "node:assert";
import sinon from "sinon";
import type { Content } from "@google/genai";
import type { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import type { RunApprovalCheckpoint } from "../../../../../domain/models/runs/RunApproval.js";
import type { RunApprovalService } from "../../../../../domain/services/runs/RunApprovalService.js";
import { ToolRoundBudget } from "../../../../../domain/services/runs/ToolRoundBudget.js";
import { GeminiChatMessageMapper, GEMINI_REPLAY_THOUGHT_SIGNATURE } from "../../../../mappers/chat/google/GeminiChatMessageMapper.js";
import { AesGcmRunApprovalContinuationProtector } from "../../../../services/runs/approval/AesGcmRunApprovalContinuationProtector.js";
import { GoogleLLMProvider } from "./GoogleLLMProvider.js";
import { googleChatRoute, developerChatRoute } from "./GoogleChatRoute.js";
import { googleModelProfiles } from "./GoogleConfig.js";
import { vertexChatProfiles } from "./VertexChatProfiles.js";

const proposal = {
  runId: "run",
  messageId: "message",
  contextRevision: 1,
  sourceHash: "caption",
  contextHash: "context",
  schemaHash: "schema",
  name: "calculator",
  arguments: JSON.stringify({ a: 10, b: 5 }),
  receiptAnswersRequest: true,
} as const;

function fixture(vertex = false) {
  const route = vertex ? googleChatRoute({ kind: "vertex", project: "fixture", location: "global" }) : developerChatRoute;
  const profiles = vertex ? vertexChatProfiles("global") : googleModelProfiles;
  const protector = new AesGcmRunApprovalContinuationProtector({ getOptionalString: () => "ab".repeat(32) } as never);
  const execute = sinon.stub().resolves({ sum: 15 });
  const evaluate = sinon.stub().resolves({ kind: "allow" });
  const readVoiceAnswer = sinon.stub().returns("Fifteen.");
  const readVoiceReceipt = sinon.stub();
  const reserve = sinon.stub().resolves();
  const continuation = sinon.stub().resolves();
  const usage = sinon.stub().resolves();
  const request = sinon.stub().returns({
    candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: "Model answer" }] } }],
  });
  const record = sinon.stub().callsFake(async input => ({
    type: "tool_invocation",
    toolInvocationId: input.providerToolCallId,
    functionName: input.functionName,
    status: input.status,
  }));
  const approvals = {
    evaluateToolCallBatch: evaluate,
    hashToolArguments: JSON.stringify,
    buildCompletedToolCalls: () => [],
    markCheckpointExecuting: sinon.stub(),
    claimCheckpointToolCallsForExecution: sinon.stub(),
    recordCheckpointToolCallResults: sinon.stub(),
    markCheckpointConsumed: sinon.stub(),
  };
  const provider = new GoogleLLMProvider(
    { execute } as never,
    { warn: sinon.stub(), error: sinon.stub() } as never,
    {
      route,
      getProfile: (model: string) => profiles.find(profile => profile.info.id === model),
      canRetrieveContextMedia: () => false,
      getModelResponse: async (contents: Content[]) => request(structuredClone(contents)),
      getModelResponseStream: async function* (contents: Content[]) { yield request(structuredClone(contents)); },
    } as never,
    { transformChatMessage: async (message: unknown) => message } as never,
    new GeminiChatMessageMapper(),
    { getNumber: () => 4 } as never,
    {
      readVoiceAnswer, readVoiceReceipt,
      recordProviderToolInvocation: record,
      updateProviderToolInvocation: record,
    } as never,
    approvals as unknown as RunApprovalService,
    protector,
  );
  const context = {
    runId: "run",
    userId: "user",
    selectedFunctionNames: ["calculator"],
    voiceTaskCoordination: true,
    firstToolProposal: proposal,
    beforeFirstModelRequest: reserve,
    beforeModelContinuation: continuation,
    onModelUsage: usage,
  } as const;
  const input: LLMResponseOptions = {
    model: route.provider + "/gemini-3.5-flash",
    messages: [{ role: "user", content: [{ type: "text", text: "What is ten plus five?" }] }],
    tools: [{ name: "calculator" }],
    userId: "user",
    runId: "run",
    toolExecutionContext: context,
  };

  function requireApproval() {
    const checkpoint: RunApprovalCheckpoint = {
      id: "checkpoint", runId: "run", provider: route.checkpoint, baseSnapshotRunId: "run",
      baseMessageCount: 1, status: "waiting", approvalRequestId: "approval",
      continuationDelta: [], toolCalls: [], createdAt: new Date(), updatedAt: new Date(),
    };

    evaluate.callsFake(async batch => {
      const [call] = batch.toolCalls;
      checkpoint.toolCalls = [{
        ...call,
        toolArgumentsHash: JSON.stringify(call.toolArguments),
        approvalRequired: true, approvalStatus: "pending", executionStatus: "pending",
      }];
      checkpoint.continuationDelta = batch.continuationProtection
        ? protector.protect({
          checkpointId: checkpoint.id, runId: checkpoint.runId, provider: batch.provider,
          binding: batch.continuationProtection, continuationDelta: batch.continuationDelta,
        })
        : batch.continuationDelta;

      return {
        kind: "approval_required",
        approvalRequest: { id: "approval", createdAt: new Date(), summary: "Calculate", gatedToolCalls: checkpoint.toolCalls },
        checkpoint,
      };
    });
    approvals.markCheckpointExecuting.resolves(checkpoint);
    approvals.claimCheckpointToolCallsForExecution.callsFake(async () => checkpoint.toolCalls);
    approvals.recordCheckpointToolCallResults.callsFake(async (_id, results) => {
      Object.assign(checkpoint.toolCalls[0], results[0]);

      return checkpoint;
    });
    approvals.markCheckpointConsumed.callsFake(async () => {
      checkpoint.status = "consumed";

      return checkpoint;
    });

    return checkpoint;
  }

  return { provider, input, context, record, request, execute, evaluate, readVoiceAnswer, readVoiceReceipt,
    reserve, continuation, usage, requireApproval };
}

describe("Google voice first tool", () => {
  for (const vertex of [false, true]) {
    const route = vertex ? "vertex" : "google";

    for (const streamed of [false, true]) {
      it(`uses the verified ${route} answer without a ${streamed ? "streamed" : "buffered"} request`, async () => {
        const f = fixture(vertex);
        const budget = new ToolRoundBudget(1);
        const prepareRequest = sinon.stub().callsFake(async (_binding, items) => items);

        f.input.toolExecutionContext = {
          ...f.context, executionSession: { prepareRequest, toolRoundBudget: budget } as never,
        };
        assert.equal(f.provider.supportsVoiceFirstTool(f.input.model), true);
        assert.equal(f.provider.supportsVoiceFirstTool(route + "/gemini-nano-banana-3"), false);
        assert.equal(f.provider.supportsVoiceFirstTool(route + "/unknown"), false);

        const events = streamed ? f.provider.getResponseStream(f.input) : f.provider.getResponseEvents(f.input);
        let sequence = 0;
        let answer = "";

        for await (const event of events) {
          if (streamed) assert.equal(event.sequence_number, ++sequence);

          if (event.type === "message.completed" && "message" in event && event.message) {
            answer = JSON.stringify(event.message.content);
          }
        }

        assert.match(answer, /Fifteen\./);

        sinon.assert.callOrder(prepareRequest, f.record, f.evaluate, f.execute, f.readVoiceAnswer);
        sinon.assert.calledOnce(f.execute);
        assert.equal(f.execute.firstCall.args[0].invocationProvider, route);
        assert.equal(f.execute.firstCall.args[0].providerToolCallId, "call_run");
        assert.equal(f.record.lastCall.args[0].status, "completed");
        assert.equal(budget.consumed, 1);
        sinon.assert.notCalled(f.request);
        sinon.assert.notCalled(f.reserve);
        sinon.assert.notCalled(f.continuation);
        sinon.assert.notCalled(f.usage);
      });
    }

    for (const decision of ["approved", "rejected"] as const) {
      it(`resumes the ${decision} ${route} checkpoint exactly once`, async () => {
        const f = fixture(vertex);
        const checkpoint = f.requireApproval();

        assert.equal((await f.provider.getResponse(f.input) as { type: string }).type, "approval.required");
        sinon.assert.notCalled(f.execute);
        sinon.assert.notCalled(f.request);
        sinon.assert.notCalled(f.reserve);

        checkpoint.status = decision;
        checkpoint.toolCalls[0].approvalStatus = decision;
        const result = await f.provider.getResponse({
          ...f.input,
          approvalResumeCheckpoint: checkpoint,
          toolExecutionContext: { ...f.context, firstToolProposal: undefined, voiceAnswerOnResume: proposal },
        });

        sinon.assert.calledOnce(f.evaluate);
        assert.equal(checkpoint.status, "consumed");

        if (decision === "approved") {
          sinon.assert.calledOnce(f.execute);
          sinon.assert.notCalled(f.request);
          sinon.assert.notCalled(f.reserve);
          assert.match(JSON.stringify(result), /Fifteen\./);
        } else {
          sinon.assert.notCalled(f.execute);
          sinon.assert.notCalled(f.readVoiceAnswer);
          sinon.assert.calledOnce(f.request);
          sinon.assert.calledOnce(f.reserve);
          assert.match(JSON.stringify(result), /Model answer/);
          assert.match(JSON.stringify(f.request.firstCall.args[0]), /tool_approval_rejected/);
          assert.match(JSON.stringify(f.request.firstCall.args[0]), /do not request that action again/);
        }
      });
    }
  }

  it("uses a committed receipt only when the registered answer is unavailable", async () => {
    const f = fixture();

    f.readVoiceAnswer.returns(undefined);
    f.readVoiceReceipt.returns({ confirmation: "Added." });

    assert.match(JSON.stringify(await f.provider.getResponse(f.input)), /Added\./);
    sinon.assert.notCalled(f.reserve);
    sinon.assert.notCalled(f.request);
  });

  for (const reason of ["no receipt", "failed", "structured", "needs reasoning", "revision"]) {
    it(`falls back once on ${reason}, replaying the exact call and result`, async () => {
      const f = fixture();

      if (reason === "no receipt") f.readVoiceAnswer.returns(undefined);
      if (reason === "failed") f.execute.rejects(new Error("invalid operation"));
      if (reason === "structured") f.input.outputFormat = "json_object";
      if (reason === "needs reasoning") {
        f.input.toolExecutionContext = {
          ...f.context, firstToolProposal: { ...proposal, receiptAnswersRequest: undefined },
        };
      }
      if (reason === "revision") {
        f.input.beforeFinalCandidate = async message => JSON.stringify(message).includes("Fifteen.")
          ? { kind: "continue", instruction: "Verify the calculation" }
          : { kind: "final", message };
      }

      const events = [];
      for await (const event of f.provider.getResponseStream(f.input)) events.push(event);

      assert.match(JSON.stringify(events.at(-1)), /Model answer/);
      sinon.assert.calledOnce(f.execute);
      sinon.assert.calledOnce(f.reserve);
      sinon.assert.calledOnce(f.request);
      sinon.assert.calledOnce(f.usage);
      sinon.assert.notCalled(f.continuation);
      sinon.assert.callOrder(f.execute, f.reserve, f.request, f.usage);

      const contents: Content[] = f.request.firstCall.args[0];

      assert.equal(contents[1].parts?.[0].thoughtSignature, GEMINI_REPLAY_THOUGHT_SIGNATURE);
      assert.deepEqual(contents[1].parts?.[0].functionCall, { name: "calculator", id: "call_run", args: { a: 10, b: 5 } });
      assert.equal(contents[2].parts?.[0].functionResponse?.id, "call_run");
      if (reason === "revision") assert.equal(contents[3].parts?.[0].text, "Verify the calculation");
    });
  }

  it("does not run malformed, stale, unselected or non-voice proposals", async () => {
    const f = fixture();

    for (const toolExecutionContext of [
      { ...f.context, runId: "other" },
      { ...f.context, userId: "other" },
      { ...f.context, voiceTaskCoordination: undefined },
      { ...f.context, selectedFunctionNames: [] },
      { ...f.context, firstToolProposal: { ...proposal, arguments: "[" } },
      { ...f.context, firstToolProposal: { ...proposal, arguments: "[]" } },
    ]) {
      await f.provider.getResponse({ ...f.input, toolExecutionContext });
    }

    await f.provider.getResponse({ ...f.input, tools: [] });
    sinon.assert.notCalled(f.evaluate);
    sinon.assert.notCalled(f.execute);
    sinon.assert.callCount(f.request, 7);
    sinon.assert.callCount(f.reserve, 7);
  });

  it("reserves a real generation after an ordinary non-voice approval", async () => {
    const f = fixture();
    const checkpoint = f.requireApproval();

    await f.provider.getResponse(f.input);
    checkpoint.status = "approved";
    checkpoint.toolCalls[0].approvalStatus = "approved";

    await f.provider.getResponse({
      ...f.input,
      approvalResumeCheckpoint: checkpoint,
      toolExecutionContext: { ...f.context, firstToolProposal: undefined, voiceTaskCoordination: undefined },
    });

    sinon.assert.calledOnce(f.execute);
    sinon.assert.calledOnce(f.reserve);
    sinon.assert.calledOnce(f.request);
    sinon.assert.notCalled(f.readVoiceAnswer);
  });

  it("honors exhausted tool budgets before recording or running the proposal", async () => {
    const f = fixture();
    const executionSession = {
      prepareRequest: async (_binding: unknown, items: Content[]) => items,
      toolRoundBudget: new ToolRoundBudget(1, 1),
    };

    await assert.rejects(f.provider.getResponse({
      ...f.input,
      toolExecutionContext: { ...f.context, executionSession: executionSession as never },
    }), { code: "tool_round_limit_exceeded" });

    sinon.assert.notCalled(f.record);
    sinon.assert.notCalled(f.execute);
    sinon.assert.notCalled(f.reserve);
    sinon.assert.notCalled(f.request);
  });

  it("honors cancellation at the approval boundary before dispatch", async () => {
    const f = fixture();
    const controller = new AbortController();

    f.evaluate.callsFake(async () => {
      controller.abort();

      return { kind: "allow" };
    });

    await assert.rejects(f.provider.getResponse({
      ...f.input,
      abortSignal: controller.signal,
      toolExecutionContext: { ...f.context, abortSignal: controller.signal },
    }), { name: "AbortError" });
    sinon.assert.notCalled(f.execute);
    sinon.assert.notCalled(f.reserve);
    sinon.assert.notCalled(f.request);
  });
});
