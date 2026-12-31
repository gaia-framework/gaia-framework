import { expect } from "chai";
import sinon from "sinon";
import type Anthropic from "@anthropic-ai/sdk";
import type { RunApprovalCheckpoint, RunToolCallCheckpoint } from "../../../../../domain/models/runs/RunApproval.js";
import { AnthropicApprovalCoordinator } from "./AnthropicApprovalCoordinator.js";
import { prepareClaudeRequest } from './AnthropicThinkingPolicy.js';
import type { RunExecutionSession } from '../../../../../domain/services/runs/RunExecutionSession.js';
import { ToolRoundBudget } from '../../../../../domain/services/runs/ToolRoundBudget.js';

describe("AnthropicApprovalCoordinator", () => {
  it('preserves prior tool turns and opaque thinking through a subagent suspension', async () => {
    const evaluateToolCallBatch = sinon.stub().resolves({ kind: 'allow' });
    const coordinator = new AnthropicApprovalCoordinator({ evaluateToolCallBatch } as never, {} as never, { execute: sinon.stub() } as never,
      'direct', 'anthropic/claude-sonnet-5', 'anthropic');
    const response = anthropicResponse();
    const pending = { role: 'assistant' as const, content: response.content as never };
    const prior = [{ role: 'assistant' as const, content: [{ type: 'thinking' as const, thinking: 'Inspecting', signature: 'prior-signature' }] },
      { role: 'user' as const, content: 'Previous tool output' }];
    await coordinator.evaluate({
      runId: 'parent', userId: 'owner', baseMessageCount: 1, response, assistantMessage: pending,
      continuationMessages: [...prior, pending],
      calls: response.content.filter((block): block is Anthropic.Messages.ToolUseBlock => block.type === 'tool_use'),
      context: { runId: 'parent', userId: 'owner', subagentCoordination: true },
    });
    expect(evaluateToolCallBatch.firstCall.args[0].continuationDelta[0].priorMessages).to.deep.equal(prior);
    expect(evaluateToolCallBatch.firstCall.args[0].continuationProtection).to.deep.equal({ transport: 'direct', model: 'anthropic/claude-sonnet-5' });
  });
  it('checkpoints the complete durable input with signed assistant blocks', async () => {
    const evaluateToolCallBatch = sinon.stub().resolves({ kind: 'allow' });
    const session: RunExecutionSession = {
      authority: { runId: 'run-1', ownerId: 'worker-1' },
      toolRoundBudget: new ToolRoundBudget(null),
      prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
      getPreparedInput: () => [],
      prepareRequest: async (_binding, items) => [...items],
    };
    const coordinator = new AnthropicApprovalCoordinator(
      { evaluateToolCallBatch } as never,
      { protect: sinon.stub(), unprotect: sinon.stub() },
      { execute: sinon.stub() } as never,
      'direct', 'anthropic/test-model', 'anthropic',
    );
    const response = anthropicResponse();
    const assistantMessage: Anthropic.Messages.MessageParam = { role: 'assistant', content: response.content as never };
    const messages: Anthropic.Messages.MessageParam[] = [{ role: 'user', content: 'Compacted history' }, assistantMessage];

    await coordinator.evaluate({
      runId: 'run-1', userId: 'user-1', baseMessageCount: 0,
      response, assistantMessage, messages, calls: [],
      context: { userId: 'user-1', runId: 'run-1', executionSession: session },
    });

    expect(evaluateToolCallBatch.firstCall.args[0].continuationDelta).to.deep.equal([{ kind: 'anthropic_messages', messages }]);
    expect(evaluateToolCallBatch.firstCall.args[0].executionSession).to.equal(session);
  });


  it("executes safe calls once, gates protected calls, and requests encrypted continuation", async () => {
    const safeCall = toolCall("safe", false);
    const gatedCall = toolCall("gated", true);
    const waiting = checkpoint([safeCall, gatedCall]);
    const withSafeResult = checkpoint([
      { ...safeCall, executionStatus: "succeeded", output: { found: true } },
      gatedCall,
    ]);
    const evaluateToolCallBatch = sinon.stub().resolves({
      kind: "approval_required",
      approvalRequest: {
        id: "approval-1",
        summary: "Approve calculator",
        createdAt: new Date("2026-08-17T12:00:00Z"),
        gatedToolCalls: [{
          providerCallId: "gated",
          toolName: "approval_required_calculator",
          toolArgumentsHash: "hash-gated",
          summary: "Approve calculator",
        }],
      },
      checkpoint: waiting,
    });
    const execute = sinon.stub().resolves({ found: true });
    const service = {
      evaluateToolCallBatch,
      hashToolArguments: sinon.stub().callsFake((value: unknown) => (
        value === safeCall.toolArguments ? "hash-safe" : "hash-gated"
      )),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([safeCall]),
      recordCheckpointToolCallResults: sinon.stub().resolves(withSafeResult),
      buildCompletedToolCalls: sinon.stub().returns([{ providerCallId: "safe" }]),
    };
    const coordinator = new AnthropicApprovalCoordinator(
      service as never,
      {} as never,
      { execute } as never,
      "direct",
      "anthropic/claude-sonnet-5",
      "anthropic",
    );
    const response = anthropicResponse();

    const result = await coordinator.evaluate({
      runId: "run-1",
      userId: "user-1",
      baseMessageCount: 2,
      response,
      assistantMessage: { role: "assistant", content: response.content as never },
      calls: response.content.filter((block): block is Anthropic.Messages.ToolUseBlock => block.type === "tool_use"),
      context: { runId: "run-1", userId: "user-1" },
    });

    sinon.assert.calledOnce(execute);
    expect(result?.event.type).to.equal("approval.required");
    expect(result?.event.completedToolCalls).to.deep.equal([{ providerCallId: "safe" }]);
    expect(evaluateToolCallBatch.firstCall.args[0].continuationProtection).to.deep.equal({
      transport: "direct",
      model: "anthropic/claude-sonnet-5",
    });
    expect(JSON.stringify(evaluateToolCallBatch.firstCall.args[0].continuationDelta)).to.contain("provider-signature");
  });

  it('replays an approved screenshot as image content without executing the stored action twice', async () => {
    const input = { op: 'screenshot', x: 0, y: 0, value: '' };
    const data = '/9j/AA==';
    const output = [{ type: 'input_image', image_url: 'data:image/jpeg;base64,' + data, detail: 'high' }];
    const approved = checkpoint([{
      ...toolCall('capture', true),
      toolName: 'code_browser',
      toolArguments: input,
      approvalStatus: 'approved',
      executionStatus: 'succeeded',
      output,
    }]);
    const service = {
      hashToolArguments: sinon.stub().returns('hash-capture'),
      markCheckpointExecuting: sinon.stub().resolves({ ...approved, status: 'executing' }),
      markCheckpointConsumed: sinon.stub().resolves(approved),
    };
    const execute = sinon.stub();
    const message = {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'capture', name: 'code_browser', input }],
    };
    const coordinator = new AnthropicApprovalCoordinator(
      service as never,
      { unprotect: sinon.stub().returns([{ kind: 'anthropic_assistant_message', message }]) } as never,
      { execute } as never,
      'direct',
      'anthropic/claude-sonnet-5',
      'anthropic',
    );

    const { messages } = await coordinator.resume(approved, { runId: 'run-1', userId: 'user-1' });
    const [request] = prepareClaudeRequest({ model: 'claude-sonnet-5', messages: [...messages] });
    expect(request.messages[1].content).to.deep.equal([{
      type: 'tool_result',
      tool_use_id: 'capture',
      content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } }],
    }]);
    expect(approved.toolCalls[0].output).to.deep.equal(output);
    sinon.assert.notCalled(execute);
    sinon.assert.calledOnce(service.markCheckpointConsumed);
  });

  it("resumes in provider order and represents rejection without executing it", async () => {
    const approved = { ...toolCall("safe", true), approvalStatus: "approved" as const };
    const rejected = { ...toolCall("gated", true), approvalStatus: "rejected" as const };
    const approvedCheckpoint = checkpoint([approved, rejected]);
    const executing = { ...approvedCheckpoint, status: "executing" as const };
    const terminal = checkpoint([
      { ...approved, executionStatus: "succeeded", output: { value: 3 } },
      { ...rejected, executionStatus: "skipped", error: { code: "tool_approval_rejected" } },
    ]);
    const execute = sinon.stub().resolves({ value: 3 });
    const service = {
      hashToolArguments: sinon.stub().callsFake((value: unknown) => value === approved.toolArguments ? "hash-safe" : "hash-gated"),
      markCheckpointExecuting: sinon.stub().resolves(executing),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([approved]),
      recordCheckpointToolCallResults: sinon.stub().resolves(terminal),
      markCheckpointConsumed: sinon.stub().resolves({ ...terminal, continuationDelta: [] }),
    };
    const assistantMessage = { role: "assistant", content: anthropicResponse().content } as const;
    const coordinator = new AnthropicApprovalCoordinator(
      service as never,
      { unprotect: sinon.stub().returns([{
        kind: "anthropic_assistant_message",
        responseId: "response-1",
        message: assistantMessage,
      }]) } as never,
      { execute } as never,
      "direct",
      "anthropic/claude-sonnet-5",
      "anthropic",
    );

    const result = await coordinator.resume(approvedCheckpoint, { runId: "run-1", userId: "user-1" });

    sinon.assert.calledOnce(execute);
    const content = result.messages[1].content as Anthropic.Messages.ToolResultBlockParam[];
    expect(content.map(block => block.tool_use_id)).to.deep.equal(["safe", "gated"]);
    expect(content[0].is_error).not.to.equal(true);
    expect(content[1].is_error).to.equal(true);
    sinon.assert.calledOnce(service.markCheckpointConsumed);
  });

  it("returns a bounded model-visible failure instead of the internal failure category", async () => {
    const approved = { ...toolCall("gated", true), approvalStatus: "approved" as const };
    const approvedCheckpoint = checkpoint([approved]);
    const executing = { ...approvedCheckpoint, status: "executing" as const };
    const failure = { ok: false, error: { code: "tool_execution_failed", message: "The tool call failed." } };
    const terminal = checkpoint([{
      ...approved,
      executionStatus: "failed",
      output: failure,
      error: "tool_execution_failed",
    }]);
    const service = {
      hashToolArguments: sinon.stub().returns("hash-gated"),
      markCheckpointExecuting: sinon.stub().resolves(executing),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([approved]),
      recordCheckpointToolCallResults: sinon.stub().resolves(terminal),
      markCheckpointConsumed: sinon.stub().resolves({ ...terminal, continuationDelta: [] }),
    };
    const coordinator = new AnthropicApprovalCoordinator(
      service as never,
      { unprotect: sinon.stub().returns([{
        kind: "anthropic_assistant_message",
        responseId: "response-1",
        message: { role: "assistant", content: anthropicResponse().content },
      }]) } as never,
      { execute: sinon.stub().rejects(new Error("private infrastructure details")) } as never,
      "direct",
      "anthropic/claude-sonnet-5",
      "anthropic",
    );

    const result = await coordinator.resume(approvedCheckpoint, { runId: "run-1", userId: "user-1" });
    const content = result.messages[1].content as Anthropic.Messages.ToolResultBlockParam[];
    const modelFailure = JSON.parse(String(content[0].content)) as {
      ok: boolean;
      error: { code: string; message: string; retryable: boolean; outcome: string };
    };

    expect(content[0].is_error).to.equal(true);
    expect(modelFailure.ok).to.equal(false);
    expect(modelFailure.error.code).to.equal("tool_execution_failed");
    expect(modelFailure.error.message).to.equal("The tool could not be completed safely.");
    expect(modelFailure.error.outcome).to.equal("unknown");
    expect(content[0].content).not.to.contain("private infrastructure details");
  });
});

function toolCall(id: string, approvalRequired: boolean): RunToolCallCheckpoint {
  return {
    providerCallId: id,
    toolName: id === "safe" ? "approval_safe_context_lookup" : "approval_required_calculator",
    toolArguments: id === "safe" ? { query: "weather" } : { a: 1, b: 2 },
    toolArgumentsHash: `hash-${id}`,
    approvalRequired,
    approvalStatus: approvalRequired ? "pending" as const : "not_required" as const,
    executionStatus: "pending" as const,
  };
}

function checkpoint(toolCalls: RunToolCallCheckpoint[]): RunApprovalCheckpoint {
  return {
    id: "checkpoint-1",
    runId: "run-1",
    approvalRequestId: "approval-1",
    provider: "anthropic_messages",
    status: "approved",
    baseSnapshotRunId: "run-1",
    baseMessageCount: 2,
    continuationDelta: [{ protected: true }],
    toolCalls,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function anthropicResponse(): Anthropic.Messages.Message {
  return {
    id: "response-1",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5",
    content: [
      { type: "thinking", thinking: "reasoning", signature: "provider-signature" },
      { type: "tool_use", id: "safe", name: "approval_safe_context_lookup", input: { query: "weather" }, caller: { type: "direct" } },
      { type: "tool_use", id: "gated", name: "approval_required_calculator", input: { a: 1, b: 2 }, caller: { type: "direct" } },
    ],
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 } as never,
  } as unknown as Anthropic.Messages.Message;
}
