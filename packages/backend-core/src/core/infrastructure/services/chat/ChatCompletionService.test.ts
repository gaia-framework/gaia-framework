import { expect } from "chai";
import { rejects } from "node:assert/strict";
import { SubagentWaitSuspended } from '../../../domain/errors/SubagentWaitSuspended.js';
import { SubagentBudgetAdmissionSuspended } from '../../../domain/errors/SubagentBudgetAdmissionSuspended.js';
import { VoiceContextSuspended } from '../../../domain/errors/VoiceContextSuspended.js';
import { RunRecoveryRequiredError } from '../../../domain/errors/RunRecoveryRequiredError.js';
import sinon from "sinon";
import { RunToolInvocationLifecycleImpl } from "../runs/approval/RunToolInvocationLifecycleImpl.js";
import { ChatCompletionService, restoreChatCompletionContext } from "./ChatCompletionService.js";
import { WinstonLoggerService } from "../logging/WinstonLoggerService.js";
import { gaiaChatCompletionMessageCodec } from "../../models/chat/completions/GaiaChatCompletionMessageCodec.js";
import { ChatCompletion } from "../../models/chat/completions/ChatCompletion.js";
import { BasicChatMessage, BasicRoles } from "../../models/chat/messages/BasicChatMessage.js";
import { DefaultToolExecutor } from "../../ai/tools/executors/DefaultToolExecutor.js";
import { ToolProcessor } from "../../ai/tools/processing/ToolProcessor.js";
import { LLMResponseIncompleteError } from "../../../domain/errors/LLMResponseIncompleteError.js";
import {
  TOOL_CORRECTION_INSTRUCTION,
  ToolExecutionFailure,
} from "../../ai/tools/executors/ToolExecutionFailure.js";
import type { RunApprovalCheckpoint, RunToolCallCheckpoint } from "../../../domain/models/runs/RunApproval.js";
import { AppError } from "../../../../shared/types/errorTypes.js";

const toolCompletion = (name = "demo_tool"): ChatCompletion => ({
  object: "chat.completion",
  choices: [{
    index: 0,
    finish_reason: "tool_calls",
    logprobs: null,
    message: {
      role: "assistant",
      content: null,
      tool_calls: [{
        id: "original-call",
        type: "function",
        function: { name, arguments: "{}" },
      }],
    },
  }],
});

const toolProcessorStub = (allFunctionNames: readonly string[] = []) => ({
  getSchemasForTools: sinon.stub().callsFake((tools?: readonly { name: string }[] | null) => (
    (tools == null ? allFunctionNames.map(name => ({ name })) : tools)
  )),
});

describe("ChatCompletionService", () => {
  afterEach(() => {
    sinon.restore();
  });

  for (const signal of [
    new SubagentWaitSuspended(['child'], 'tool_wait', undefined, 'any'),
    new SubagentBudgetAdmissionSuspended('budget_exhausted'),
    new VoiceContextSuspended('task', 'hold', 'Continue?'),
    new RunRecoveryRequiredError(),
  ]) {
    it(`preserves ${signal.name} after checkpointing without logging a tool failure or continuing`, async () => {
      const logger = sinon.createStubInstance(WinstonLoggerService);
      const execute = sinon.stub().rejects(signal);
      const evaluateToolCallBatch = sinon.stub().resolves({ kind: 'allow' });
      const beforeModelContinuation = sinon.stub();
      const service = new ChatCompletionService(logger, { execute } as never, toolProcessorStub() as never,
        { evaluateToolCallBatch } as never);
      await rejects(service.handleApprovalAwareToolCompletionResponse(
        toolCompletion('subagent_wait'), 'provider/model', gaiaChatCompletionMessageCodec, 'user', 'conversation', undefined,
        { userId: 'user', runId: 'parent', subagentCoordination: true, beforeModelContinuation },
        'parent', [{ name: 'subagent_wait' }],
      ), error => error === signal);
      sinon.assert.callOrder(evaluateToolCallBatch, execute);
      sinon.assert.calledWithMatch(evaluateToolCallBatch, { runId: 'parent', subagentCoordination: true });
      sinon.assert.notCalled(beforeModelContinuation);
      sinon.assert.notCalled(logger.error);
    });
  }

  it('rejects an unknown function before admission without logging its generated name', async () => {
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const executor = sinon.createStubInstance(DefaultToolExecutor);
    const service = new ChatCompletionService(logger, executor, toolProcessorStub() as never);
    await rejects(service.handleApprovalAwareToolCompletionResponse(
      toolCompletion('private_name'), 'provider/model', gaiaChatCompletionMessageCodec, 'user', null, null, undefined,
      'parent', [{ name: 'subagent_wait' }],
    ), /not selected/);
    sinon.assert.notCalled(executor.execute);
    sinon.assert.calledOnceWithExactly(logger.warn, 'Invalid chat-completion tool batch.', { reason: 'unselected_tool' });
  });

  it("does not mutate or pass through the caller's message array", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const service = new ChatCompletionService(
      loggerService,
      { execute: sinon.stub() } as any,
      toolProcessorStub() as never,
    );
    const originalMessage = new BasicChatMessage("Hello", BasicRoles.User);
    const messages = Object.freeze([originalMessage]);
    const request = sinon.stub().callsFake(async (providerMessages) => {
      expect(providerMessages).not.to.equal(messages);
      providerMessages.push(new BasicChatMessage("mutated copy", BasicRoles.User));
      return {
        object: "chat.completion" as const,
        choices: [{
          index: 0,
          finish_reason: "stop" as const,
          logprobs: null,
          message: { role: "assistant" as const, content: "done" },
        }],
      };
    });

    await service.getChatCompletion(request, messages, "provider/model");

    expect(messages).to.deep.equal([originalMessage]);
  });

  it("does not execute even a syntactically complete tool call when the turn hit its output limit", async () => {
    const executor = sinon.createStubInstance(DefaultToolExecutor);
    const service = new ChatCompletionService(
      sinon.createStubInstance(WinstonLoggerService),
      executor,
      sinon.createStubInstance(ToolProcessor),
    );
    const completion = toolCompletion();
    completion.choices[0].finish_reason = "length";

    await rejects(
      service.handleToolCompletionResponse(completion, "provider/model", gaiaChatCompletionMessageCodec, "user-1"),
      error => error instanceof LLMResponseIncompleteError && error.outputLimitReached,
    );

    sinon.assert.notCalled(executor.execute);
  });

  it("executes supported parallel tool calls and preserves their provider messages", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub();
    execute.withArgs(sinon.match.has("toolName", "first_tool")).resolves({ first: true });
    execute.withArgs(sinon.match.has("toolName", "second_tool")).resolves({ second: true });
    const service = new ChatCompletionService(loggerService, { execute } as any, toolProcessorStub() as never);
    const completion: ChatCompletion = {
      object: "chat.completion",
      choices: [{
        index: 0,
        finish_reason: "tool_calls",
        logprobs: null,
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "call-1", type: "function", function: { name: "first_tool", arguments: "{}" } },
            { id: "call-2", type: "function", function: { name: "second_tool", arguments: "{}" } },
          ],
        },
      }],
    };

    const providerMessages = await service.handleToolCompletionResponse(
      completion,
      "openai/gpt-4o",
      gaiaChatCompletionMessageCodec,
      "user-1",
    );

    sinon.assert.calledTwice(execute);
    expect(providerMessages).to.have.length(3);
    expect(providerMessages.slice(1).map(message => JSON.parse(message.content as string))).to.deep.equal([
      { first: true },
      { second: true },
    ]);
  });

  it("returns a sanitized failed result to the canonical provider loop", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub();
    execute.onFirstCall().rejects(new Error("tool failed"));
    const completionRequest = sinon.stub();

    const service = new ChatCompletionService(
      loggerService,
      { execute } as any,
      toolProcessorStub() as never,
    );

    const result = await service.handleToolCompletionResponse(
      toolCompletion("create_scheduled_task"),
      "openai/gpt-5.6-terra",
      gaiaChatCompletionMessageCodec,
      "user-1",
      "conv-1",
      undefined,
    );

    const toolResult = result[1] as { content: string };
    expect(JSON.parse(toolResult.content)).to.deep.equal({
      ok: false,
      error: {
        code: "tool_execution_failed",
        message: "The tool could not be completed safely.",
        retryable: false,
        outcome: "unknown",
      },
    });
    expect(result[2]).to.include({ role: "user", content: TOOL_CORRECTION_INSTRUCTION });
    expect(execute.firstCall.args[0]).to.deep.include({
      toolName: "create_scheduled_task",
      providerToolCallId: "original-call",
    });
    expect(execute.firstCall.args[0].context).to.deep.include({
      userId: "user-1",
      conversation: { id: "conv-1" },
    });
    sinon.assert.calledOnce(execute);
    sinon.assert.notCalled(completionRequest);
    sinon.assert.calledWith(
      loggerService.error,
      "Trusted chat-completion tool execution failed.",
      { toolName: "create_scheduled_task", category: "Error" },
    );
  });

  it("preserves explicitly retryable not-executed failures for model correction", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub().rejects(new ToolExecutionFailure(
      "invalid_tool_arguments",
      true,
      "not_executed",
      "The supplied tool arguments were invalid.",
    ));
    const service = new ChatCompletionService(loggerService, { execute } as any, toolProcessorStub() as never);

    const result = await service.handleToolCompletionResponse(
      toolCompletion(),
      "openai/gpt-5.6-luna",
      gaiaChatCompletionMessageCodec,
      "user-1",
    );

    expect(JSON.parse((result[1] as { content: string }).content)).to.deep.equal({
      ok: false,
      error: {
        code: "invalid_tool_arguments",
        message: "The supplied tool arguments were invalid.",
        retryable: true,
        outcome: "not_executed",
      },
    });
  });

  it("gives the model a safe driver explanation without repeating the device action", async () => {
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub().rejects(new AppError(409, "private device diagnostic", {
      code: "connected_device_action_unavailable",
      details: { reason: "temperature_driver_unconfigured", componentId: "private component" },
    }));
    const service = new ChatCompletionService(logger, { execute } as never, toolProcessorStub() as never);

    const messages = await service.handleToolCompletionResponse(
      toolCompletion("connected_device_invoke_action"),
      "openai/gpt-5.6-terra",
      gaiaChatCompletionMessageCodec,
      "user-1",
    );

    const output = JSON.parse((messages[1] as { content: string }).content);

    expect(output.error.code).to.equal("connected_device_action_unavailable");
    expect(output.error.message).to.contain("A real temperature sensor driver is not configured");
    expect(output.error).to.include({ retryable: false, outcome: "unknown" });
    expect(JSON.stringify(messages)).not.to.contain("private");
    sinon.assert.calledOnce(execute);
  });

  it("settles parallel successes and failures without repeating successful calls", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub();
    execute.withArgs(sinon.match.has("toolName", "first_tool")).resolves({ first: true });
    execute.withArgs(sinon.match.has("toolName", "failed_tool")).rejects(new Error("private failure"));
    execute.withArgs(sinon.match.has("toolName", "third_tool")).resolves({ third: true });
    const completion: ChatCompletion = {
      object: "chat.completion",
      choices: [{
        index: 0,
        finish_reason: "tool_calls",
        logprobs: null,
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "call-1", type: "function", function: { name: "first_tool", arguments: "{}" } },
            { id: "call-2", type: "function", function: { name: "failed_tool", arguments: "{}" } },
            { id: "call-3", type: "function", function: { name: "third_tool", arguments: "{}" } },
          ],
        },
      }],
    };
    const service = new ChatCompletionService(loggerService, { execute } as any, toolProcessorStub() as never);

    const result = await service.handleToolCompletionResponse(
      completion,
      "openai/gpt-4o",
      gaiaChatCompletionMessageCodec,
      "user-1",
    );

    sinon.assert.calledThrice(execute);
    expect(result).to.have.length(5);
    expect(JSON.parse((result[1] as { content: string }).content)).to.deep.equal({ first: true });
    expect(JSON.parse((result[2] as { content: string }).content)).to.deep.include({ ok: false });
    expect(JSON.parse((result[3] as { content: string }).content)).to.deep.equal({ third: true });
    expect(result[4]).to.include({ role: "user", content: TOOL_CORRECTION_INSTRUCTION });
  });

  it("parks a gated Chat Completions call without executing it", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub();
    const gated = approvalCheckpointCall("original-call", "demo_tool", true);
    const checkpoint = approvalCheckpoint([gated]);
    const approvals = {
      evaluateToolCallBatch: sinon.stub().resolves({
        kind: "approval_required",
        approvalRequest: {
          id: "approval-1",
          summary: "Approve demo tool",
          createdAt: new Date("2026-08-20T12:00:00Z"),
          gatedToolCalls: [{
            providerCallId: "original-call",
            toolName: "demo_tool",
            toolArgumentsHash: "{}",
            summary: "Approve demo tool",
          }],
        },
        checkpoint,
      }),
      hashToolArguments: sinon.stub().returns("{}"),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([]),
      buildCompletedToolCalls: sinon.stub().returns([]),
    };
    const invocations = {
      recordProviderToolInvocation: sinon.stub().resolves({}),
      updateProviderToolInvocation: sinon.stub().resolves({}),
    };
    const service = new ChatCompletionService(
      loggerService,
      { execute } as never,
      toolProcessorStub() as never,
      approvals as never,
      invocations as never,
    );

    const result = await service.handleApprovalAwareToolCompletionResponse(
      toolCompletion(),
      "groq/model-1",
      gaiaChatCompletionMessageCodec,
      "user-1",
      "conversation-1",
      undefined,
      { runId: "run-1", userId: "user-1", conversation: { id: "conversation-1" } },
      "run-1",
      [{ name: "demo_tool" }],
      2,
    );

    expect(result.kind).to.equal("approval_required");
    sinon.assert.notCalled(execute);
    expect(approvals.evaluateToolCallBatch.firstCall.args[0]).to.deep.include({
      provider: "chat_completions",
      runId: "run-1",
      userId: "user-1",
      baseMessageCount: 2,
    });
    expect(checkpoint.continuationDelta).not.to.equal(
      approvals.evaluateToolCallBatch.firstCall.args[0].continuationDelta,
    );
  });

  it("accepts a selected tool collection after resolving its function schemas", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const checkpoint = approvalCheckpoint([
      approvalCheckpointCall("original-call", "demo_tool", true),
    ]);
    const approvals = {
      evaluateToolCallBatch: sinon.stub().resolves({
        kind: "approval_required",
        approvalRequest: {
          id: "approval-1",
          summary: "Approve demo tool",
          createdAt: new Date("2026-08-20T12:00:00Z"),
          gatedToolCalls: [],
        },
        checkpoint,
      }),
      hashToolArguments: sinon.stub().callsFake((value: unknown) => JSON.stringify(value)),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([]),
      buildCompletedToolCalls: sinon.stub().returns([]),
    };
    const toolProcessor = {
      getSchemasForTools: sinon.stub().withArgs([{ name: "demo-collection" }]).returns([
        { name: "demo_tool" },
      ]),
    };
    const service = new ChatCompletionService(
      loggerService,
      { execute: sinon.stub() } as never,
      toolProcessor as never,
      approvals as never,
    );

    const result = await service.handleApprovalAwareToolCompletionResponse(
      toolCompletion(),
      "groq/model-1",
      gaiaChatCompletionMessageCodec,
      "user-1",
      "conversation-1",
      undefined,
      { runId: "run-1", userId: "user-1", conversation: { id: "conversation-1" } },
      "run-1",
      [{ name: "demo-collection" }],
    );

    expect(result.kind).to.equal("approval_required");
    sinon.assert.calledTwice(toolProcessor.getSchemasForTools);
  });

  it("uses every enabled tool when the selection is omitted", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const checkpoint = approvalCheckpoint([
      approvalCheckpointCall("original-call", "demo_tool", true),
    ]);
    const approvals = {
      evaluateToolCallBatch: sinon.stub().resolves({
        kind: "approval_required",
        approvalRequest: {
          id: "approval-1",
          summary: "Approve demo tool",
          createdAt: new Date("2026-08-20T12:00:00Z"),
          gatedToolCalls: [],
        },
        checkpoint,
      }),
      hashToolArguments: sinon.stub().callsFake((value: unknown) => JSON.stringify(value)),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([]),
      buildCompletedToolCalls: sinon.stub().returns([]),
    };
    const service = new ChatCompletionService(
      loggerService,
      { execute: sinon.stub() } as never,
      toolProcessorStub(["demo_tool"]) as never,
      approvals as never,
    );

    const result = await service.handleApprovalAwareToolCompletionResponse(
      toolCompletion(),
      "groq/model-1",
      gaiaChatCompletionMessageCodec,
      "user-1",
      "conversation-1",
      undefined,
      { runId: "run-1", userId: "user-1", conversation: { id: "conversation-1" } },
      "run-1",
      undefined,
    );

    expect(result.kind).to.equal("approval_required");
  });

  it("executes only safe calls before a mixed Chat Completions approval pause", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const execute = sinon.stub().resolves({ found: true });
    const safe = approvalCheckpointCall("call-safe", "safe_lookup", false);
    const gated = approvalCheckpointCall("call-gated", "send_email", true);
    const checkpoint = approvalCheckpoint([safe, gated]);
    const terminal = approvalCheckpoint([
      { ...safe, executionStatus: "succeeded", output: { found: true } },
      gated,
    ]);
    const approvals = {
      evaluateToolCallBatch: sinon.stub().resolves({
        kind: "approval_required",
        approvalRequest: {
          id: "approval-1",
          summary: "Approve external action",
          createdAt: new Date("2026-08-20T12:00:00Z"),
          gatedToolCalls: [],
        },
        checkpoint,
      }),
      hashToolArguments: sinon.stub().callsFake((value: unknown) => JSON.stringify(value)),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([safe]),
      recordCheckpointToolCallResults: sinon.stub().resolves(terminal),
      buildCompletedToolCalls: sinon.stub().returns([{ providerCallId: "call-safe" }]),
    };
    const service = new ChatCompletionService(
      loggerService,
      { execute } as never,
      toolProcessorStub() as never,
      approvals as never,
      {
        recordProviderToolInvocation: sinon.stub().resolves({}),
        updateProviderToolInvocation: sinon.stub().resolves({}),
      } as never,
    );
    const completion: ChatCompletion = {
      object: "chat.completion",
      choices: [{
        index: 0,
        finish_reason: "tool_calls",
        logprobs: null,
        message: {
          role: "assistant",
          content: "I will check first.",
          tool_calls: [
            { id: "call-safe", type: "function", function: { name: "safe_lookup", arguments: "{}" } },
            { id: "call-gated", type: "function", function: { name: "send_email", arguments: "{}" } },
          ],
        },
      }],
    };

    const result = await service.handleApprovalAwareToolCompletionResponse(
      completion,
      "deepseek/model-1",
      gaiaChatCompletionMessageCodec,
      "user-1",
      "conversation-1",
      undefined,
      { runId: "run-1", userId: "user-1", conversation: { id: "conversation-1" } },
      "run-1",
      [{ name: "safe_lookup" }, { name: "send_email" }],
    );

    expect(result.kind).to.equal("approval_required");
    sinon.assert.calledOnce(execute);
    expect(execute.firstCall.args[0].toolName).to.equal("safe_lookup");
  });

  it("resumes Chat Completions with stored and approved outcomes in provider order", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const safe = {
      ...approvalCheckpointCall("call-safe", "safe_lookup", false),
      executionStatus: "succeeded" as const,
      output: { found: true },
    };
    const approved = {
      ...approvalCheckpointCall("call-gated", "send_email", true),
      approvalStatus: "approved" as const,
    };
    const checkpoint = approvalCheckpoint([safe, approved], toolCompletionWithCalls([
      { id: "call-safe", type: "function", function: { name: "safe_lookup", arguments: "{}" } },
      { id: "call-gated", type: "function", function: { name: "send_email", arguments: "{}" } },
    ]).choices[0].message);
    const terminal = approvalCheckpoint([
      safe,
      { ...approved, executionStatus: "succeeded", output: { sent: true } },
    ], toolCompletionWithCalls([
      { id: "call-safe", type: "function", function: { name: "safe_lookup", arguments: "{}" } },
      { id: "call-gated", type: "function", function: { name: "send_email", arguments: "{}" } },
    ]).choices[0].message);
    const execute = sinon.stub().resolves({ sent: true });
    const lifecycle = sinon.createStubInstance(RunToolInvocationLifecycleImpl);
    lifecycle.publishCheckpointResults.resolves();
    const approvals = {
      markCheckpointExecuting: sinon.stub().resolves({ ...checkpoint, status: "executing" }),
      hashToolArguments: sinon.stub().callsFake((value: unknown) => JSON.stringify(value)),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([approved]),
      recordCheckpointToolCallResults: sinon.stub().resolves(terminal),
      getRejectedToolNames: sinon.stub().resolves(new Set()),
      markCheckpointConsumed: sinon.stub().resolves({ ...terminal, status: "consumed", continuationDelta: [] }),
    };
    const service = new ChatCompletionService(
      loggerService,
      { execute } as never,
      toolProcessorStub() as never,
      approvals as never,
      { updateProviderToolInvocation: sinon.stub().resolves({}) } as never,
      lifecycle,
    );

    const result = await service.resumeToolCompletionResponse(
      checkpoint,
      "groq/model-1",
      gaiaChatCompletionMessageCodec,
      { runId: "run-1", userId: "user-1", conversation: { id: "conversation-1" } },
      [{ name: "safe_lookup" }, { name: "send_email" }],
    );

    expect(result.kind).to.equal("continued");
    if (result.kind === "continued") {
      expect(result.messages).to.have.length(3);
      expect((result.messages[1] as { tool_call_id?: string }).tool_call_id).to.equal("call-safe");
      expect((result.messages[2] as { tool_call_id?: string }).tool_call_id).to.equal("call-gated");
    }
    sinon.assert.calledOnce(execute);
    sinon.assert.calledOnce(approvals.markCheckpointConsumed);
    sinon.assert.calledOnceWithExactly(lifecycle.publishCheckpointResults, terminal, ["call-gated"]);
    sinon.assert.callOrder(approvals.recordCheckpointToolCallResults, lifecycle.publishCheckpointResults, approvals.markCheckpointConsumed);
  });

  for (const executionStatus of ["succeeded", "failed"] as const) {
    it(`publishes a ${executionStatus} resumed result and replays it without reexecuting`, async () => {
      const logger = sinon.createStubInstance(WinstonLoggerService);
      const lifecycle = sinon.createStubInstance(RunToolInvocationLifecycleImpl);
      lifecycle.publishCheckpointResults.onFirstCall().rejects(new Error("Event persistence unavailable"));
      lifecycle.publishCheckpointResults.onSecondCall().resolves();
      const approved = { ...approvalCheckpointCall("call-1", "send_email", true), approvalStatus: "approved" as const };
      const checkpoint = approvalCheckpoint([approved], toolCompletionWithCalls([
        { id: "call-1", type: "function", function: { name: "send_email", arguments: "{}" } },
      ]).choices[0].message);
      const terminal = { ...checkpoint, toolCalls: [{ ...approved, executionStatus, output: { ok: executionStatus === "succeeded" } }] };
      const execute = sinon.stub();
      if (executionStatus === "succeeded") execute.resolves({ ok: true });
      else execute.rejects(new Error("Tool failed"));
      const approvals = {
        markCheckpointExecuting: sinon.stub(),
        hashToolArguments: sinon.stub().callsFake((value: unknown) => JSON.stringify(value)),
        claimCheckpointToolCallsForExecution: sinon.stub().resolves([approved]),
        recordCheckpointToolCallResults: sinon.stub().resolves(terminal),
        getRejectedToolNames: sinon.stub().resolves(new Set()),
        markCheckpointConsumed: sinon.stub().resolves({ ...terminal, status: "consumed" }),
      };
      approvals.markCheckpointExecuting.onFirstCall().resolves(checkpoint);
      approvals.markCheckpointExecuting.onSecondCall().resolves(terminal);
      const update = sinon.stub().resolves({});
      const service = new ChatCompletionService(logger, { execute } as never, toolProcessorStub() as never,
        approvals as never, { updateProviderToolInvocation: update } as never, lifecycle);
      const resume = () => service.resumeToolCompletionResponse(checkpoint, "groq/model-1",
        gaiaChatCompletionMessageCodec, { runId: "run-1", userId: "user-1" }, [{ name: "send_email" }]);

      await rejects(resume(), /Event persistence unavailable/);
      sinon.assert.notCalled(approvals.markCheckpointConsumed);
      expect((await resume()).kind).to.equal("continued");
      sinon.assert.calledOnce(execute);
      sinon.assert.calledOnce(approvals.claimCheckpointToolCallsForExecution);
      sinon.assert.calledOnce(approvals.recordCheckpointToolCallResults);
      sinon.assert.calledTwice(lifecycle.publishCheckpointResults);
      sinon.assert.alwaysCalledWithExactly(lifecycle.publishCheckpointResults, terminal, ["call-1"]);
      sinon.assert.callOrder(update, lifecycle.publishCheckpointResults, approvals.markCheckpointConsumed);
    });
  }

  it("restores completed provider turns before a gated turn without repeating safe calls", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const priorAssistant = toolCompletionWithCalls([
      { id: "call-prior-safe", type: "function", function: { name: "safe_lookup", arguments: "{}" } },
    ]).choices[0].message;
    const pendingAssistant = toolCompletionWithCalls([
      { id: "call-gated", type: "function", function: { name: "send_email", arguments: "{}" } },
    ]).choices[0].message;
    const approved = {
      ...approvalCheckpointCall("call-gated", "send_email", true),
      approvalStatus: "approved" as const,
    };
    const checkpoint = approvalSequenceCheckpoint(
      [approved],
      [{
        assistant: priorAssistant,
        results: [{
          callId: "call-prior-safe",
          status: "completed",
          output: {
            toolCallId: "call-prior-safe",
            toolName: "safe_lookup",
            content: JSON.stringify({ found: true }),
          },
        }],
      }],
      pendingAssistant,
    );
    const terminal = {
      ...checkpoint,
      toolCalls: [{
        ...approved,
        executionStatus: "succeeded" as const,
        output: { sent: true },
      }],
    };
    const execute = sinon.stub().resolves({ sent: true });
    const approvals = {
      markCheckpointExecuting: sinon.stub().resolves({ ...checkpoint, status: "executing" }),
      hashToolArguments: sinon.stub().callsFake((value: unknown) => JSON.stringify(value)),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([approved]),
      recordCheckpointToolCallResults: sinon.stub().resolves(terminal),
      getRejectedToolNames: sinon.stub().withArgs(checkpoint.runId).resolves(new Set(["previously_declined"])),
      markCheckpointConsumed: sinon.stub().resolves({
        ...terminal,
        status: "consumed",
        continuationDelta: [],
      }),
    };
    const service = new ChatCompletionService(
      loggerService,
      { execute } as never,
      toolProcessorStub() as never,
      approvals as never,
      { updateProviderToolInvocation: sinon.stub().resolves({}) } as never,
    );

    const result = await service.resumeToolCompletionResponse(
      checkpoint,
      "groq/model-1",
      gaiaChatCompletionMessageCodec,
      { runId: "run-1", userId: "user-1", conversation: { id: "conversation-1" } },
      [{ name: "safe_lookup" }, { name: "send_email" }, { name: "previously_declined" }],
    );

    expect(result.kind).to.equal("continued");
    if (result.kind === "continued") {
      expect(result.remainingTools).to.deep.equal([{ name: "safe_lookup" }, { name: "send_email" }]);
      expect(result.messages).to.have.length(4);
      expect((result.messages[1] as { tool_call_id?: string }).tool_call_id).to.equal(
        "call-prior-safe",
      );
      expect((result.messages[3] as { tool_call_id?: string }).tool_call_id).to.equal(
        "call-gated",
      );
      expect(result.continuationTurns).to.have.length(2);
    }
    sinon.assert.calledOnceWithMatch(execute, { toolName: "send_email" });
    expect(execute.neverCalledWith(sinon.match.has("toolName", "safe_lookup"))).to.equal(true);
  });
});

function approvalCheckpointCall(
  providerCallId: string,
  toolName: string,
  approvalRequired: boolean,
): RunToolCallCheckpoint {
  return {
    providerCallId,
    toolName,
    toolArguments: {},
    toolArgumentsHash: "{}",
    approvalRequired,
    approvalStatus: approvalRequired ? "pending" : "not_required",
    executionStatus: "pending",
  };
}

function approvalCheckpoint(
  toolCalls: RunToolCallCheckpoint[],
  assistant = toolCompletion().choices[0].message,
): RunApprovalCheckpoint {
  return {
    id: "checkpoint-1",
    runId: "run-1",
    approvalRequestId: "approval-1",
    provider: "chat_completions",
    status: "approved",
    baseSnapshotRunId: "run-1",
    baseMessageCount: 2,
    continuationDelta: [{
      kind: "chat_completion_tool_turn",
      model: "groq/model-1",
      assistant: assistant as never,
    }],
    toolCalls,
    createdAt: new Date("2026-08-20T12:00:00Z"),
    updatedAt: new Date("2026-08-20T12:00:00Z"),
  };
}

function approvalSequenceCheckpoint(
  toolCalls: RunToolCallCheckpoint[],
  completedTurns: readonly unknown[],
  pendingAssistant: ChatCompletion["choices"][number]["message"],
): RunApprovalCheckpoint {
  return {
    ...approvalCheckpoint(toolCalls, pendingAssistant),
    continuationDelta: [{
      kind: "chat_completion_tool_turn_sequence",
      version: 1,
      model: "groq/model-1",
      completedTurns,
      pendingAssistant,
    } as never],
  };
}

function toolCompletionWithCalls(
  calls: NonNullable<ChatCompletion["choices"][number]["message"]["tool_calls"]>,
): ChatCompletion {
  return {
    ...toolCompletion(),
    choices: [{
      ...toolCompletion().choices[0],
      message: { role: "assistant", content: "I will check first.", tool_calls: calls },
    }],
  };
}


describe('restored Chat Completions coordination context', () => {
  const current = [{ role: 'system', content: 'Current canonical Maple result: 650' },
    { role: 'user', content: 'Original history already compacted' }];
  const restored = [{ role: 'system', content: 'Previous coordination state' },
    { role: 'assistant', content: 'Retained compacted history' },
    { role: 'tool', content: 'Newly completed Cedar and Birch' }];

  it('refreshes parent instructions without replaying original history or dropping saved tool turns', () => {
    const output = restoreChatCompletionContext(current, restored, { durableExecution: true } as RunApprovalCheckpoint,
      { userId: 'owner', subagentCoordination: true });
    expect(output).to.deep.equal([current[0], ...restored.slice(1)]);
  });

  it('keeps ordinary durable and non-durable restoration behavior', () => {
    expect(restoreChatCompletionContext(current, restored, { durableExecution: true } as RunApprovalCheckpoint))
      .to.deep.equal(restored);
    expect(restoreChatCompletionContext(current, restored, {} as RunApprovalCheckpoint,
      { userId: 'owner', subagentCoordination: true })).to.deep.equal([...current, ...restored]);
  });
});
