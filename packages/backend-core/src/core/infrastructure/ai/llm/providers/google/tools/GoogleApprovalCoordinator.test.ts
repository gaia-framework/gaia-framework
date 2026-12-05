import { expect } from "chai";
import sinon from "sinon";
import type { RunApprovalCheckpoint } from "../../../../../../domain/models/runs/RunApproval.js";
import { GoogleApprovalCoordinator } from "./GoogleApprovalCoordinator.js";
import type { RunExecutionSession } from '../../../../../../domain/services/runs/RunExecutionSession.js';
import { ToolRoundBudget } from '../../../../../../domain/services/runs/ToolRoundBudget.js';
import assert from 'node:assert/strict';
import { googleChatRoute } from '../GoogleChatRoute.js';
import { AesGcmRunApprovalContinuationProtector } from '../../../../../services/runs/approval/AesGcmRunApprovalContinuationProtector.js';

describe("GoogleApprovalCoordinator", () => {
  it('protects Vertex tool continuations across workers and rejects a changed project, location, model or backend before execution', async () => {
    const model = 'vertex/gemini-3.5-flash-lite';
    const route = (project = 'fixture-project', location = 'global') => googleChatRoute({ kind: 'vertex', project, location });
    const protector = () => new AesGcmRunApprovalContinuationProtector({ getOptionalString: () => 'ab'.repeat(32) } as never);
    const evaluate = sinon.stub().resolves({ kind: 'allow' });
    const content = { role: 'model', parts: [{ thoughtSignature: 'signed', functionCall: { name: 'inspect', args: {} } }] };
    const calls = { evaluateToolCallBatch: evaluate, markCheckpointExecuting: sinon.stub(), markCheckpointConsumed: sinon.stub() };
    const coordinator = (binding = route(), id = model) => new GoogleApprovalCoordinator(calls as never,
      {} as never, undefined, undefined, id, protector(), binding);

    await coordinator().evaluate({ runId: 'run', userId: 'user', baseMessageCount: 1, continuationContents: [content],
      calls: [{ internalId: 'c', name: 'inspect', args: {} }], context: { userId: 'user', runId: 'run' } });
    const input = evaluate.firstCall.args[0];
    const checkpoint = { id: 'cp', runId: 'run', provider: input.provider, toolCalls: [],
      continuationDelta: protector().protect({ checkpointId: 'cp', runId: 'run', provider: input.provider,
        binding: input.continuationProtection, continuationDelta: input.continuationDelta }) } as unknown as RunApprovalCheckpoint;
    const context = { userId: 'user', runId: 'run' };

    for (const incompatible of [
      coordinator(route('another-project')), coordinator(route('fixture-project', 'eu')),
      coordinator(route(), 'vertex/gemini-4-carbon'), coordinator(googleChatRoute({ kind: 'developer', apiKey: 'fixture' })),
    ]) await assert.rejects(incompatible.resume(checkpoint, context));

    sinon.assert.notCalled(calls.markCheckpointExecuting);

    calls.markCheckpointExecuting.resolves(checkpoint);
    calls.markCheckpointConsumed.resolves(checkpoint);

    const resumed = await coordinator().resume(checkpoint, context);

    expect(resumed.contents[0]).to.deep.equal(content);
  });
  it('retains native thought signatures and provider function IDs in subagent continuations', async () => {
    const evaluateToolCallBatch = sinon.stub().resolves({ kind: 'allow' });
    const coordinator = new GoogleApprovalCoordinator({ evaluateToolCallBatch } as never, { execute: sinon.stub() } as never);
    const contents = [{ role: 'model', parts: [{ thoughtSignature: 'opaque-signature', functionCall: { id: 'native-call', name: 'subagent_wait', args: {} } }] }];
    await coordinator.evaluate({
      runId: 'parent', userId: 'owner', baseMessageCount: 1, continuationContents: contents,
      calls: [{ internalId: 'native-call', providerId: 'native-call', name: 'subagent_wait', args: {} }],
      context: { runId: 'parent', userId: 'owner', subagentCoordination: true },
    });
    expect(evaluateToolCallBatch.firstCall.args[0].continuationDelta[0].contents).to.deep.equal(contents);
    expect(evaluateToolCallBatch.firstCall.args[0].toolCalls[0].providerCallId).to.equal('native-call');
  });
  it('protects the complete durable input without replacing real thought signatures', async () => {
    const evaluateToolCallBatch = sinon.stub().resolves({ kind: 'allow' });
    const session: RunExecutionSession = {
      authority: { runId: 'run-1', ownerId: 'worker-1' },
      toolRoundBudget: new ToolRoundBudget(null),
      prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
      getPreparedInput: () => [],
      prepareRequest: async (_binding, items) => [...items],
    };
    const coordinator = new GoogleApprovalCoordinator(
      { evaluateToolCallBatch } as never,
      { execute: sinon.stub() } as never,
      undefined,
      undefined,
      'google/test-model',
      { protect: sinon.stub(), unprotect: sinon.stub() },
    );
    const contents = [
      { role: 'user', parts: [{ text: 'Compacted history' }] },
      { role: 'model', parts: [{ thoughtSignature: 'real-signature', functionCall: { name: 'read', args: {} } }] },
    ];

    await coordinator.evaluate({
      runId: 'run-1', userId: 'user-1', baseMessageCount: 0,
      continuationContents: contents, calls: [{ internalId: 'call', name: 'read', args: {} }],
      context: { userId: 'user-1', runId: 'run-1', executionSession: session },
    });

    const request = evaluateToolCallBatch.firstCall.args[0];

    expect(request.executionSession).to.equal(session);
    expect(request.continuationDelta[0].contents).to.deep.equal(contents);
    expect(request.continuationProtection).to.deep.equal({ version: 2, model: 'google/test-model', codecVersion: 1 });
  });


  it("stores a safe sentinel for unserializable tool arguments", async () => {
    const evaluateToolCallBatch = sinon.stub().resolves({ kind: "allow" });
    const coordinator = new GoogleApprovalCoordinator({
      evaluateToolCallBatch,
    } as never, { execute: sinon.stub() } as never);
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    await coordinator.evaluate({
      runId: "run-1",
      userId: "user-1",
      baseMessageCount: 1,
      continuationContents: [],
      calls: [
        { internalId: "call-1", name: "circular", args: circular },
        { internalId: "call-2", name: "bigint", args: { value: BigInt(1) } },
      ],
      context: { userId: "user-1", runId: "run-1" },
    });

    expect(evaluateToolCallBatch.firstCall.args[0].toolCalls.map(
      (call: { toolArguments: unknown }) => call.toolArguments,
    )).to.deep.equal(["[unserializable]", "[unserializable]"]);
  });

  it("stores a replay-safe continuation and returns an approval event", async () => {
    const evaluateToolCallBatch = sinon.stub().resolves({
      kind: "approval_required",
      approvalRequest: {
        id: "approval-1",
        checkpointId: "checkpoint-1",
        summary: "Approve write",
        createdAt: new Date("2026-08-17T12:00:00Z"),
        gatedToolCalls: [{
          providerCallId: "call-1",
          toolName: "write_file",
          toolArgumentsHash: "hash",
          summary: "Approve write_file",
        }],
      },
      checkpoint: {
        id: "checkpoint-1",
        toolCalls: [{
          providerCallId: "call-1",
          toolName: "write_file",
          toolArguments: { path: "file.txt" },
          toolArgumentsHash: "hash",
          approvalRequired: true,
          approvalStatus: "pending",
          executionStatus: "pending",
        }],
      },
    });
    const coordinator = new GoogleApprovalCoordinator({
      evaluateToolCallBatch,
      hashToolArguments: sinon.stub().returns("hash"),
      buildCompletedToolCalls: sinon.stub().returns([]),
    } as never, { execute: sinon.stub() } as never);

    const event = await coordinator.evaluate({
      runId: "run-1",
      userId: "user-1",
      baseMessageCount: 1,
      continuationContents: [{
        role: "model",
        parts: [{
          thought: true,
          text: "thinking",
          thoughtSignature: "real-provider-signature",
        }, {
          functionCall: { id: "call-1", name: "write_file", args: { path: "file.txt" } },
        }],
      }, {
        role: "user",
        parts: [{
          functionResponse: { id: "earlier-call", name: "lookup", response: { ok: true } },
        }],
      }],
      calls: [{
        internalId: "call-1",
        providerId: "call-1",
        name: "write_file",
        args: { path: "file.txt" },
      }],
      context: { userId: "user-1", runId: "run-1" },
    });

    expect(event?.type).to.equal("approval.required");
    const continuation = evaluateToolCallBatch.firstCall.args[0].continuationDelta;
    expect(JSON.stringify(continuation)).not.to.contain("real-provider-signature");
    expect(JSON.stringify(continuation)).to.contain("skip_thought_signature_validator");
    expect(continuation[0].contents[1]).to.deep.equal({
      role: "user",
      parts: [{
        functionResponse: { id: "earlier-call", name: "lookup", response: { ok: true } },
      }],
    });
  });

  it("resumes an approved checkpoint with the original function identity", async () => {
    const toolCall = {
      providerCallId: "call-1",
      toolName: "write_file",
      toolArguments: { path: "file.txt" },
      toolArgumentsHash: "hash",
      approvalRequired: true,
      approvalStatus: "approved",
      executionStatus: "pending",
    } as const;
    const checkpoint = {
      id: "checkpoint-1",
      runId: "run-1",
      approvalRequestId: "approval-1",
      provider: "google_generate_content",
      status: "approved",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 1,
      continuationDelta: [{
        kind: "google_contents",
        contents: [{
          role: "model",
          parts: [{
            functionCall: { id: "call-1", name: "write_file", args: { path: "file.txt" } },
            thoughtSignature: "skip_thought_signature_validator",
          }],
        }],
      }],
      toolCalls: [toolCall],
      createdAt: new Date(),
      updatedAt: new Date(),
    } as unknown as RunApprovalCheckpoint;
    const terminalCheckpoint = {
      ...checkpoint,
      toolCalls: [{ ...toolCall, executionStatus: "succeeded", output: { ok: true } }],
    } as unknown as RunApprovalCheckpoint;
    const runApprovalService = {
      hashToolArguments: sinon.stub().returns("hash"),
      markCheckpointExecuting: sinon.stub().resolves(checkpoint),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([toolCall]),
      recordCheckpointToolCallResults: sinon.stub().resolves(terminalCheckpoint),
      markCheckpointConsumed: sinon.stub().resolves(terminalCheckpoint),
    };
    const execute = sinon.stub().resolves({ ok: true });
    const updateProviderToolInvocation = sinon.stub().resolves({
      type: "tool_invocation",
      toolInvocationId: "call-1",
      toolName: "write_file",
      status: "completed",
    });
    const coordinator = new GoogleApprovalCoordinator(
      runApprovalService as never,
      { execute } as never,
      { updateProviderToolInvocation } as never,
    );

    const resolution = await coordinator.resume(
      checkpoint,
      { userId: "user-1", runId: "run-1" },
    );

    sinon.assert.calledOnce(execute);
    expect(resolution.contents[1]).to.deep.equal({
      role: "user",
      parts: [{
        functionResponse: {
          id: "call-1",
          name: "write_file",
          response: { output: { ok: true } },
        },
      }],
    });
    expect(resolution.toolInvocations).to.have.length(1);
    sinon.assert.calledWithMatch(updateProviderToolInvocation, {
      provider: "google",
      providerToolCallId: "call-1",
      status: "completed",
    });
    sinon.assert.calledWith(runApprovalService.markCheckpointConsumed, "checkpoint-1");
  });
});
