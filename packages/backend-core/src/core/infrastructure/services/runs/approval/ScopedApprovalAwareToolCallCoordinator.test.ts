import { expect } from "chai";
import sinon from "sinon";
import type {
  RunApprovalCheckpoint,
  RunApprovalJsonValue,
  RunToolCallCheckpoint,
} from "../../../../domain/models/runs/RunApproval.js";
import { ScopedApprovalAwareToolCallCoordinator } from "./ScopedApprovalAwareToolCallCoordinator.js";

describe("ScopedApprovalAwareToolCallCoordinator", () => {
  afterEach(() => sinon.restore());

  for (const delegated of [false, true]) {
    it(`checkpoints ${delegated ? 'delegated' : 'ordinary'} version-1 external calls before execution and consumes completed batches`, async () => {
      let persisted = false;
      let consumed = false;
      const session = { authority: { runId: 'run-1', ownerId: 'owner', token: 1 }, toolRoundBudget: { consumed: 1 } };
      const evaluate = sinon.stub().callsFake(async input => {
        expect(input.baseMessageCount).to.equal(0, 'Durable continuation contains its complete context');
        expect(input.executionSession).to.equal(session);
        persisted = true;

        return { kind: 'allow' };
      });
      const completeVoiceToolBatch = sinon.stub().callsFake(async (runId, authority) => {
        expect(runId).to.equal('run-1');
        expect(authority).to.equal(session.authority);
        consumed = true;
      });
      const service = approvalService({ evaluateToolCallBatch: evaluate, completeVoiceToolBatch });
      const execute = sinon.stub().callsFake(async () => {
        expect(persisted).to.equal(true, 'Checkpoint must exist before a tool can run');
        expect(consumed).to.equal(false);

        return { found: true };
      });
      const coordinator = createCoordinator(service, execute, invocationService());
      const events = await collect(coordinator.execute({
        runId: 'run-1',
        userId: 'user-1',
        model: 'acme/model-1',
        baseMessageCount: 7,
        selectedTools: [{ name: 'safe_lookup' }],
        calls: [{ providerCallId: 'safe-call', toolName: 'safe_lookup', arguments: { query: 'status' } }],
        continuation: { responseId: 'response-1' },
        context: {
          runId: 'run-1',
          userId: 'user-1',
          ...(delegated ? { subagentCoordination: true } : {}),
          execution: { version: 1, durable: true, maxToolCallRounds: null },
          executionSession: session as never
        },
      }));

      expect(events.at(-1)?.kind).to.equal('completed');
      sinon.assert.calledOnce(execute);
      sinon.assert.callOrder(evaluate, execute, completeVoiceToolBatch);
      expect(consumed).to.equal(true);
    });
  }

  it('retains legacy history offsets and does not consume a nonexistent execution checkpoint', async () => {
    const service = approvalService({ completeVoiceToolBatch: sinon.stub() });
    const events = await collect(createCoordinator(service, sinon.stub().resolves({ found: true }), invocationService()).execute({
      runId: 'run-1',
      userId: 'user-1',
      model: 'acme/model-1',
      baseMessageCount: 7,
      selectedTools: [{ name: 'safe_lookup' }],
      calls: [{ providerCallId: 'safe-call', toolName: 'safe_lookup', arguments: {} }],
      continuation: { responseId: 'response-1' },
      context: { runId: 'run-1', userId: 'user-1' },
    }));

    expect(service.evaluateToolCallBatch.firstCall.args[0].baseMessageCount).to.equal(7);
    sinon.assert.notCalled(service.completeVoiceToolBatch);
    expect(events.at(-1)?.kind).to.equal('completed');
  });

  it("executes safe calls once, leaves gated calls untouched, and emits the existing approval event", async () => {
    const safe = checkpointCall("safe-call", "safe_lookup", false);
    const gated = checkpointCall("gated-call", "send_email", true);
    const waiting = checkpoint([safe, gated]);
    const withSafeResult = checkpoint([
      { ...safe, executionStatus: "succeeded", output: { found: true } },
      gated,
    ]);
    const runApprovalService = approvalService({
      evaluateToolCallBatch: sinon.stub().resolves({
        kind: "approval_required",
        approvalRequest: approvalRequest(),
        checkpoint: waiting,
      }),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([safe]),
      recordCheckpointToolCallResults: sinon.stub().resolves(withSafeResult),
      buildCompletedToolCalls: sinon.stub().returns([{ providerCallId: "safe-call" }]),
    });
    const execute = sinon.stub().resolves({ found: true });
    const invocations = invocationService();
    const coordinator = createCoordinator(runApprovalService, execute, invocations);

    const events = await collect(coordinator.execute({
      runId: "run-1",
      userId: "user-1",
      model: "acme/model-1",
      baseMessageCount: 3,
      selectedTools: [{ name: "safe_lookup" }, { name: "send_email" }],
      calls: [
        { providerCallId: "safe-call", toolName: "safe_lookup", arguments: { query: "status" } },
        {
          providerCallId: "gated-call",
          toolName: "send_email",
          arguments: { recipient: "user@example.test" }
        },
      ],
      continuation: { responseId: "response-1" },
      context: { runId: "run-1", userId: "user-1" },
    }));

    sinon.assert.calledOnce(execute);
    expect(execute.firstCall.args[0]).to.include({ toolName: "safe_lookup" });
    expect(events.map(event => event.kind)).to.deep.equal([
      "tool_invocation",
      "tool_invocation",
      "tool_invocation",
      "tool_invocation",
      "approval_required",
    ]);
    const evaluation = runApprovalService.evaluateToolCallBatch.firstCall.args[0];

    expect(evaluation.provider).to.equal("external:acme");
    expect(evaluation.continuationProtection).to.deep.equal({
      version: 2,
      model: "acme/model-1",
      codecVersion: 4,
    });
    const approval = events.at(-1);

    expect(approval?.kind).to.equal("approval_required");

    if (approval?.kind === "approval_required") {
      expect(approval.event.completedToolCalls).to.deep.equal([{ providerCallId: "safe-call" }]);
    }
  });

  it("resumes in provider order, reuses safe results, and never executes rejected calls", async () => {
    const safe = {
      ...checkpointCall("safe-call", "safe_lookup", false),
      executionStatus: "succeeded" as const,
      output: { found: true },
    };
    const approved = {
      ...checkpointCall("approved-call", "send_email", true),
      approvalStatus: "approved" as const,
    };
    const rejected = {
      ...checkpointCall("rejected-call", "delete_record", true),
      approvalStatus: "rejected" as const,
    };
    const approvedCheckpoint = checkpoint([safe, approved, rejected]);
    const terminal = checkpoint([
      safe,
      { ...approved, executionStatus: "succeeded", output: { messageId: "message-1" } },
      { ...rejected, executionStatus: "skipped", output: rejectionOutput() },
    ]);
    const runApprovalService = approvalService({
      markCheckpointExecuting: sinon.stub().resolves({ ...approvedCheckpoint, status: "executing" }),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([approved]),
      recordCheckpointToolCallResults: sinon.stub().resolves(terminal),
      markCheckpointConsumed: sinon.stub().resolves({ ...terminal, status: "consumed", continuationDelta: [] }),
    });
    const execute = sinon.stub().resolves({ messageId: "message-1" });
    const protector = {
      unprotect: sinon.stub().returns([{ responseId: "response-1" }]),
    };
    const coordinator = createCoordinator(runApprovalService, execute, invocationService(), protector);

    const events = await collect(coordinator.resume({
      checkpoint: approvedCheckpoint,
      model: "acme/model-1",
      selectedTools: [
        { name: "safe_lookup" },
        { name: "send_email" },
        { name: "delete_record" },
      ],
      context: { runId: "run-1", userId: "user-1" },
    }));

    sinon.assert.calledOnceWithExactly(execute, sinon.match.has("toolName", "send_email"));
    sinon.assert.calledWith(protector.unprotect, sinon.match({
      binding: { version: 2, model: "acme/model-1", codecVersion: 4 },
    }));
    const completed = events.at(-1);

    expect(completed?.kind).to.equal("completed");

    if (completed?.kind === "completed") {
      expect(completed.continuation).to.deep.equal({ responseId: "response-1" });
      expect(completed.outcomes.map(outcome => ({
        id: outcome.providerCallId,
        status: outcome.status,
        retryable: outcome.retryable,
        certainty: outcome.outcome,
      }))).to.deep.equal([
        { id: "safe-call", status: "completed", retryable: false, certainty: "completed" },
        { id: "approved-call", status: "completed", retryable: false, certainty: "completed" },
        { id: "rejected-call", status: "skipped", retryable: false, certainty: "not_executed" },
      ]);
    }

    sinon.assert.calledOnce(runApprovalService.markCheckpointConsumed);
  });

  it('resolves durable provider continuation media through the Run approval service before replay', async () => {
    const saved = {
      ...checkpoint([{
        ...checkpointCall('safe-call', 'safe_lookup', false),
        executionStatus: 'succeeded',
        output: { found: true }
      }]),
      durableExecution: true,
      approvalRequestId: null
    };
    const service = approvalService({
      resolveProviderContinuation: sinon.stub().resolves([{ responseId: 'resolved-media-context' }]),
      resolveToolResult: sinon.stub().callsFake(async value => value),
      markCheckpointExecuting: sinon.stub().resolves(saved),
      getActiveCheckpointForRun: sinon.stub().resolves(saved),
      markCheckpointConsumed: sinon.stub().resolves({ ...saved, status: 'consumed' }),
    });
    const protector = { unprotect: sinon.stub().throws(new Error('Must not bypass model-input media resolution')) };
    const events = await collect(createCoordinator(service, sinon.stub(), invocationService(), protector).resume({
      checkpoint: saved,
      model: 'acme/model-1',
      selectedTools: [{ name: 'safe_lookup' }],
      context: {
        runId: 'run-1',
        userId: 'user-1',
        execution: { version: 1, durable: true, maxToolCallRounds: null },
        executionSession: { authority: { runId: 'run-1' } } as never
      },
    }));

    sinon.assert.calledOnceWithExactly(service.resolveProviderContinuation, saved, { version: 2, model: 'acme/model-1', codecVersion: 4 });
    sinon.assert.notCalled(protector.unprotect);
    sinon.assert.callOrder(service.resolveProviderContinuation, service.markCheckpointExecuting);
    const completed = events.at(-1);

    expect(completed?.kind).to.equal('completed');

    if (completed?.kind === 'completed') expect(completed.continuation).to.deep.equal({ responseId: 'resolved-media-context' });
  });

  it("fails before persistence or execution for unselected, duplicate, or non-JSON calls", async () => {
    const runApprovalService = approvalService();
    const execute = sinon.stub();
    const invocations = invocationService();
    const coordinator = createCoordinator(runApprovalService, execute, invocations);
    const base = {
      runId: "run-1",
      userId: "user-1",
      model: "acme/model-1",
      baseMessageCount: 0,
      selectedTools: [{ name: "safe_lookup" }],
      continuation: { responseId: "response-1" },
      context: { runId: "run-1", userId: "user-1" },
    } as const;

    await expectRejected(collect(coordinator.execute({
      ...base,
      calls: [{ providerCallId: "call-1", toolName: "not_selected", arguments: {} }],
    })), /not selected/);
    await expectRejected(collect(coordinator.execute({
      ...base,
      calls: [
        { providerCallId: "call-1", toolName: "safe_lookup", arguments: {} },
        { providerCallId: "call-1", toolName: "safe_lookup", arguments: {} },
      ],
    })), /nonempty and unique/);
    await expectRejected(collect(coordinator.execute({
      ...base,
      calls: [{
        providerCallId: "call-1",
        toolName: "safe_lookup",
        arguments: { score: Number.NaN },
      }],
    })), /JSON-safe/);

    sinon.assert.notCalled(runApprovalService.evaluateToolCallBatch);
    sinon.assert.notCalled(invocations.recordProviderToolInvocation);
    sinon.assert.notCalled(execute);
  });

  it("fails closed when the checkpoint belongs to another provider", async () => {
    const coordinator = createCoordinator(approvalService(), sinon.stub(), invocationService());

    await expectRejected(collect(coordinator.resume({
      checkpoint: { ...checkpoint([]), provider: "external:other" },
      model: "acme/model-1",
      selectedTools: [],
      context: { runId: "run-1", userId: "user-1" },
    })), /does not belong/);
  });

  it("bounds external tool output without retrying an operation of unknown outcome", async () => {
    const execute = sinon.stub().resolves({ payload: "x".repeat(1_048_576) });
    const coordinator = createCoordinator(approvalService(), execute, invocationService());

    const events = await collect(coordinator.execute({
      runId: "run-1",
      userId: "user-1",
      model: "acme/model-1",
      baseMessageCount: 0,
      selectedTools: [{ name: "safe_lookup" }],
      calls: [{
        providerCallId: "call-1",
        toolName: "safe_lookup",
        arguments: { query: "status" },
      }],
      continuation: { responseId: "response-1" },
      context: { runId: "run-1", userId: "user-1" },
    }));

    const completed = events.at(-1);

    expect(completed?.kind).to.equal("completed");

    if (completed?.kind === "completed") {
      expect(completed.outcomes).to.deep.include({
        providerCallId: "call-1",
        status: "failed",
        output: {
          ok: false,
          error: {
            code: "tool_output_too_large",
            message: "The tool completed without a safely deliverable result.",
            retryable: false,
            outcome: "unknown",
          },
        },
        retryable: false,
        outcome: "unknown",
      });
    }

    sinon.assert.calledOnce(execute);
  });
});

function createCoordinator(
  runApprovalService: ReturnType<typeof approvalService>,
  execute: sinon.SinonStub,
  invocations: ReturnType<typeof invocationService>,
  protector: { unprotect: sinon.SinonStub } = { unprotect: sinon.stub() },
) {
  return new ScopedApprovalAwareToolCallCoordinator<{ responseId: string }>(
    "acme",
    {
      version: 4,
      encode: value => [structuredClone(value)],
      decode: values => structuredClone(values[0] as { responseId: string }),
    },
    runApprovalService as never,
    protector as never,
    {
      getSchemasForTools: (tools: readonly { name: string }[]) => tools.flatMap(tool => (
        tool.name === "external-approval-example"
          ? [{ name: "safe_lookup" }, { name: "send_email" }, { name: "delete_record" }]
          : [{ name: tool.name }]
      )),
    } as never,
    { execute } as never,
    invocations as never,
  );
}

function approvalService(overrides: Record<string, sinon.SinonStub> = {}) {
  return {
    evaluateToolCallBatch: sinon.stub().resolves({ kind: "allow" }),
    completeVoiceToolBatch: sinon.stub().resolves(),
    resolveProviderContinuation: sinon.stub().resolves([]),
    hashToolArguments: sinon.stub().callsFake((value: unknown) => JSON.stringify(value)),
    claimCheckpointToolCallsForExecution: sinon.stub().resolves([]),
    recordCheckpointToolCallResults: sinon.stub(),
    buildCompletedToolCalls: sinon.stub().returns([]),
    markCheckpointExecuting: sinon.stub(),
    markCheckpointConsumed: sinon.stub(),
    ...overrides,
  };
}

function invocationService() {
  return {
    recordProviderToolInvocation: sinon.stub().callsFake(async (input: Record<string, unknown>) => ({
      type: "tool_invocation",
      toolInvocationId: `invocation-${input.providerToolCallId}`,
      contentItemId: `content-${input.providerToolCallId}`,
      toolId: "external",
      functionName: input.functionName,
      status: input.status,
    })),
    updateProviderToolInvocation: sinon.stub().callsFake(async (input: Record<string, unknown>) => ({
      type: "tool_invocation",
      toolInvocationId: `invocation-${input.providerToolCallId}`,
      contentItemId: `content-${input.providerToolCallId}`,
      toolId: "external",
      functionName: input.functionName,
      status: input.status,
    })),
  };
}

function checkpointCall(
  providerCallId: string,
  toolName: string,
  approvalRequired: boolean,
): RunToolCallCheckpoint {
  const toolArguments: RunApprovalJsonValue = toolName === "safe_lookup"
    ? { query: "status" }
    : { id: 1 };
  return {
    providerCallId,
    toolName,
    toolArguments,
    toolArgumentsHash: JSON.stringify(toolArguments),
    approvalRequired,
    approvalStatus: approvalRequired ? "pending" : "not_required",
    executionStatus: "pending",
  };
}

function checkpoint(toolCalls: RunToolCallCheckpoint[]): RunApprovalCheckpoint {
  return {
    id: "checkpoint-1",
    runId: "run-1",
    approvalRequestId: "approval-1",
    provider: "external:acme",
    status: "approved",
    baseSnapshotRunId: "run-1",
    baseMessageCount: 3,
    continuationDelta: [{ kind: "protected" }],
    toolCalls,
    createdAt: new Date("2026-08-20T12:00:00Z"),
    updatedAt: new Date("2026-08-20T12:00:00Z"),
  };
}

function approvalRequest() {
  return {
    id: "approval-1",
    summary: "Approve external action",
    createdAt: new Date("2026-08-20T12:00:00Z"),
    gatedToolCalls: [{
      providerCallId: "gated-call",
      toolName: "send_email",
      toolArgumentsHash: "hash-gated",
      summary: "Send this email",
    }],
  };
}

function rejectionOutput() {
  return {
    ok: false,
    error: {
      code: "tool_approval_rejected",
      message: "The user rejected this tool call.",
      retryable: false,
      outcome: "not_executed",
    },
  };
}

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const value of source) values.push(value);
  return values;
}

async function expectRejected(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  try {
    await promise;
    expect.fail("Expected operation to reject");
  } catch (error) {
    expect((error as Error).message).to.match(pattern);
  }
}
