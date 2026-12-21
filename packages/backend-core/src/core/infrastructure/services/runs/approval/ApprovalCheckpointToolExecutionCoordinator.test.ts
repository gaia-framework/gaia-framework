import { consumeFreshGuiActivityClaim } from '../../../../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import { workspaceCommandId } from '../../../../../shared/utils/workspaceCommandIdentity.js';
import type { ToolExecutorExecuteParams } from '../../../ai/tools/base/ToolExecutor.js';
import { SubagentBudgetAdmissionSuspended } from '../../../../domain/errors/SubagentBudgetAdmissionSuspended.js';
import { expect } from "chai";
import sinon from "sinon";
import type {
  RunApprovalCheckpoint,
  RunToolCallCheckpoint,
} from "../../../../domain/models/runs/RunApproval.js";
import { ApprovalCheckpointToolExecutionCoordinator } from "./ApprovalCheckpointToolExecutionCoordinator.js";
import { VoiceContextSuspended } from '../../../../domain/errors/VoiceContextSuspended.js';
import { SubagentWaitSuspended } from '../../../../domain/errors/SubagentWaitSuspended.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { poolHeldCapacityMessage } from '../../../../../shared/domain/errors/WorkspaceCapacityFullError.js';
import { ToolRoundBudget } from '../../../../domain/services/runs/ToolRoundBudget.js';

describe("ApprovalCheckpointToolExecutionCoordinator", () => {
  for (const mode of ['safe', 'approved']) {
    it(`carries only new durable claim custody through the ${mode} coordinator path`, async () => {
      const original = { ...toolCall('new', false), toolName: 'workspace_write_file', toolArguments: { runId: 'workspace', path: 'a', content: 'b' } };
      let saved = { ...checkpoint([original]), durableExecution: true };
      const service = { hashToolArguments: sinon.stub().returns('hash-new'),
        claimCheckpointToolCallsForExecution: sinon.stub().resolves([{ ...original, executionStatus: 'executing' }]),
        getActiveCheckpointForRun: sinon.stub().callsFake(async () => saved), resolveToolResult: sinon.stub().callsFake(async value => value),
        recordCheckpointToolCallResults: sinon.stub().callsFake(async (_id, results) => {
          saved = { ...saved, toolCalls: [{ ...original, ...results[0] }] }; return saved;
        }) };
      const execute = sinon.stub().callsFake(async (params: ToolExecutorExecuteParams) => {
        expect(consumeFreshGuiActivityClaim({ targetId: 'workspace', action: 'write_file', payload: { filePath: 'a', content: 'b' }, timeoutMs: 1000,
          idempotencyKey: workspaceCommandId('run-1', 'new', 'write_file'), workspaceGuiFreshClaim: params.context.workspaceGuiFreshClaim,
          workspaceExpectation: { workspaceId: 'workspace', userId: 'owner', parentRunId: 'run-1', generation: 1 } })).to.equal(true);
        return 'done';
      });
      const coordinator = new ApprovalCheckpointToolExecutionCoordinator(service as never, { execute });
      const context = { userId: 'owner', runId: 'run-1', execution: { durable: true, maxToolCallRounds: null } };
      if (mode === 'safe') await coordinator.executePendingSafeToolCalls(saved, context);
      else await coordinator.resolveCheckpointToolCalls(saved, context);
      sinon.assert.calledOnce(execute); sinon.assert.calledOnce(service.claimCheckpointToolCallsForExecution);
    });
  }

  it('bounds ordinary encoded blobs before media resolution without treating arbitrary data as images', async () => {
    const output = { image_url: `data:image/png;base64,${'A'.repeat(50_000)}`, note: 'Untrusted historical tool data' };
    const call = { ...toolCall('blob', false), executionStatus: 'succeeded' as const, output };
    const saved = { ...checkpoint([call]), durableExecution: true };
    const service = {
      hashToolArguments: sinon.stub().returns('hash-blob'), getActiveCheckpointForRun: sinon.stub().resolves(saved),
      resolveToolResult: sinon.stub().callsFake(async value => { expect(value).to.have.property('truncated', true); return value; }),
    };
    const execute = sinon.stub();
    const coordinator = new ApprovalCheckpointToolExecutionCoordinator(service as never, { execute });
    const before = JSON.stringify(saved);
    const result = await coordinator.resolveCheckpointToolCalls(saved, { userId: 'owner', execution: { durable: true, maxToolCallRounds: null } });
    expect(result.results[0].output).to.have.property('truncated', true);
    expect(JSON.stringify(result.results[0].output).length).to.be.lessThan(6_000);
    expect(JSON.stringify(saved)).to.equal(before);
    sinon.assert.notCalled(execute);
  });

  it('projects the verified self-held refusal for its original queued start and preserves sibling receipts', async () => {
    const calls = ['refused', 'sibling'].map(id => ({ ...toolCall(id, false), toolName: 'workspace_run_start',
      executionStatus: 'succeeded' as const, output: { status: 'queued', runnerProvider: 'kubernetes', runId: id } }));
    const saved = { ...checkpoint(calls), durableExecution: true };
    const original = structuredClone(saved);
    const service = { hashToolArguments: sinon.stub().callsFake(args => 'hash-' + args.id),
      getActiveCheckpointForRun: sinon.stub().resolves(saved), resolveToolResult: sinon.stub().callsFake(async value => value) };
    const execute = sinon.stub();
    const coordinator = new ApprovalCheckpointToolExecutionCoordinator(service as never, { execute });
    const projected = await coordinator.resolveCheckpointToolCalls(saved, { userId: 'owner', execution: { durable: true, maxToolCallRounds: null },
      executionSession: { authority: { runId: saved.runId, ownerId: 'worker' }, toolRoundBudget: new ToolRoundBudget(null),
        getPreparedInput: () => [], prepareRequest: async (_binding, items) => [...items],
        prepareExternalTurn: async (_binding, messages) => messages,
        declinedWorkspaceStart: (checkpointId, callId) => checkpointId === saved.id && callId === 'refused' ? 'refused' : undefined } });
    expect(projected.results.map(result => result.output)).to.deep.equal([
      { runId: 'refused', runnerProvider: 'kubernetes', status: 'retained', outcome: 'not_executed', message: poolHeldCapacityMessage },
      original.toolCalls[1].output,
    ]);
    expect(projected.checkpoint).to.deep.equal(original);
    sinon.assert.notCalled(execute);
  });

  it('bounds durable provider results while retaining original persisted and resumed output', async () => {
    const output = { text: 'x'.repeat(100_000) };
    const pending = toolCall('large', false);
    let saved = { ...checkpoint([pending]), durableExecution: true };
    const service = {
      hashToolArguments: sinon.stub().returns('hash-large'),
      getActiveCheckpointForRun: sinon.stub().callsFake(async () => saved),
      resolveToolResult: sinon.stub().callsFake(async output => output),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([pending]),
      recordCheckpointToolCallResults: sinon.stub().callsFake(async (_id, results) => {
        saved = { ...saved, toolCalls: [{ ...pending, ...results[0] }] };

        return saved;
      }),
    };
    const execute = sinon.stub().resolves(output);
    const coordinator = new ApprovalCheckpointToolExecutionCoordinator(service as never, { execute });
    const context = { runId: 'run-1', userId: 'user-1', execution: { durable: true, maxToolCallRounds: null } };
    const first = await coordinator.resolveCheckpointToolCalls(saved, context);
    const resumed = await coordinator.resolveCheckpointToolCalls(saved, context);

    expect(saved.toolCalls[0].output).to.deep.equal(output);
    expect(first.results[0].output).to.have.property('truncated', true);
    expect(resumed.results[0].output).to.deep.equal(first.results[0].output);
    sinon.assert.calledOnce(execute);
  });

  it("persists safe failure explanations across approval continuation without re-executing them", async () => {
    const approved = { ...toolCall("device", true), approvalStatus: "approved" as const };
    let saved = checkpoint([approved]);
    const service = {
      hashToolArguments: sinon.stub().returns("hash-device"),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([approved]),
      recordCheckpointToolCallResults: sinon.stub().callsFake(async (_id, results: RunToolCallCheckpoint[]) => {
        saved = checkpoint(results.map(result => ({ ...approved, ...result })));

        return saved;
      }),
    };
    const execute = sinon.stub().rejects(new AppError(403, "private permission diagnostic"));
    const coordinator = new ApprovalCheckpointToolExecutionCoordinator(service as never, { execute });

    const first = await coordinator.resolveCheckpointToolCalls(saved, { userId: "user-1" });
    const resumed = await coordinator.resolveCheckpointToolCalls(saved, { userId: "user-1" });

    expect(first.results[0].executionStatus).to.equal("failed");
    expect(first.results[0].output).to.have.nested.property("error.code", "tool_access_denied");
    expect(resumed.results[0].output).to.deep.equal(first.results[0].output);
    expect(JSON.stringify(saved)).not.to.contain("private");
    sinon.assert.calledOnce(execute);
  });

  for (const suspension of [new VoiceContextSuspended('task', 'hold', 'Continue?'), new SubagentWaitSuspended(['child']), new SubagentBudgetAdmissionSuspended('budget_exhausted')])
    it(`persists a completed sibling and resumes the suspended ${suspension.name} call after process replacement`, async () => {
      let saved = checkpoint([toolCall('first', false), toolCall('second', false)]);
      const service = {
        hashToolArguments: sinon.stub().callsFake((args: unknown) => args === saved.toolCalls[0].toolArguments ? 'hash-first' : 'hash-second'),
        claimCheckpointToolCallsForExecution: sinon.stub().callsFake(async (_id: string, ids: string[]) => saved.toolCalls.filter(call => ids.includes(call.providerCallId))),
        recordCheckpointToolCallResults: sinon.stub().callsFake(async (_id: string, results: RunToolCallCheckpoint[]) => {
          saved = {
            ...saved,
            toolCalls: saved.toolCalls.map(call => ({ ...call, ...results.find(result => result.providerCallId === call.providerCallId) }))
          };

          return saved;
        }),
        deferCheckpointToolCalls: sinon.stub().resolves(),
      };
      const execute = sinon.stub();

      execute.onFirstCall().resolves({ code: 123 });
      execute.onSecondCall().rejects(suspension);
      let failure: unknown;

      try {
        await new ApprovalCheckpointToolExecutionCoordinator(service as never, { execute }).resolveCheckpointToolCalls(saved, { userId: 'user' });
      }
      catch (error) {
        failure = error;
      }

      expect(failure).to.equal(suspension);
      expect(saved.toolCalls[0].executionStatus).to.equal('succeeded');
      sinon.assert.calledOnceWithExactly(service.deferCheckpointToolCalls, saved.id, ['second']);

      execute.resetHistory();
      execute.resetBehavior();
      execute.resolves({ code: 456 });
      const result = await new ApprovalCheckpointToolExecutionCoordinator(service as never, { execute }).resolveCheckpointToolCalls(saved, { userId: 'user' });

      sinon.assert.calledOnce(execute);
      expect(execute.firstCall.args[0].providerToolCallId).to.equal('second');
      expect(execute.firstCall.args[0].toolArguments).to.equal(JSON.stringify(saved.toolCalls[1].toolArguments));
      expect(result.results.map(item => item.output)).to.deep.equal([{ code: 123 }, { code: 456 }]);
    });

  it("claims and executes only pending safe calls before approval", async () => {
    const safe = toolCall("safe", false);
    const gated = toolCall("gated", true);
    const waiting = checkpoint([safe, gated]);
    const terminal = checkpoint([
      { ...safe, executionStatus: "succeeded", output: { found: true } },
      gated,
    ]);
    const service = {
      hashToolArguments: sinon.stub().callsFake((value: unknown) => (
        value === safe.toolArguments ? "hash-safe" : "hash-gated"
      )),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([safe]),
      recordCheckpointToolCallResults: sinon.stub().resolves(terminal),
    };
    const execute = sinon.stub().resolves({ found: true });
    const coordinator = new ApprovalCheckpointToolExecutionCoordinator(
      service as never,
      { execute } as never,
    );

    const result = await coordinator.executePendingSafeToolCalls(
      waiting,
      { runId: "run-1", userId: "user-1" },
    );

    expect(result).to.equal(terminal);
    expect(service.claimCheckpointToolCallsForExecution.firstCall.args[1]).to.deep.equal(["safe"]);
    sinon.assert.calledOnce(execute);
  });

  it("reuses stored outcomes and skips rejected calls in provider order", async () => {
    const stored = {
      ...toolCall("safe", false),
      executionStatus: "succeeded" as const,
      output: { found: true },
    };
    const approved = {
      ...toolCall("approved", true),
      approvalStatus: "approved" as const,
    };
    const rejected = {
      ...toolCall("rejected", true),
      approvalStatus: "rejected" as const,
    };
    const executing = checkpoint([stored, approved, rejected]);
    const service = {
      hashToolArguments: sinon.stub().callsFake((value: unknown) => {
        if (value === stored.toolArguments)
          return "hash-safe";

        if (value === approved.toolArguments)
          return "hash-approved";

        return "hash-rejected";
      }),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([approved]),
      recordCheckpointToolCallResults: sinon.stub().callsFake(async (_id, results) => checkpoint([
        stored,
        { ...approved, executionStatus: "succeeded", output: { value: 3 } },
        {
          ...rejected,
          ...results.find((value: { providerCallId: string }) => value.providerCallId === "rejected")
        },
      ])),
    };
    const execute = sinon.stub().resolves({ value: 3 });
    const observeReplay = sinon.stub().throws(new Error('Telemetry offline'));
    const coordinator = new ApprovalCheckpointToolExecutionCoordinator(
      service as never,
      { execute, observeReplay },
    );

    const result = await coordinator.resolveCheckpointToolCalls(
      executing,
      { runId: "run-1", userId: "user-1" },
    );

    expect(result.results.map(value => [value.providerCallId, value.executionStatus])).to.deep.equal([
      ["safe", "succeeded"],
      ["approved", "succeeded"],
      ["rejected", "skipped"],
    ]);
    sinon.assert.calledOnceWithExactly(observeReplay, stored.toolName, 'succeeded');
    sinon.assert.calledOnce(execute);
  });

  it("fails before execution when arguments or provider call IDs changed", async () => {
    const duplicated = checkpoint([toolCall("same", false), toolCall("same", false)]);
    const coordinator = new ApprovalCheckpointToolExecutionCoordinator(
      { hashToolArguments: sinon.stub().returns("hash-same") } as never,
      { execute: sinon.stub() } as never,
    );

    await expectRejected(
      coordinator.executePendingSafeToolCalls(duplicated, { userId: "user-1" }),
      "duplicate provider call IDs",
    );
  });
});

async function expectRejected(promise: Promise<unknown>, message: string): Promise<void> {
  try {
    await promise;

    expect.fail("Expected promise to reject");
  } catch (error) {
    expect(String(error)).to.contain(message);
  }
}

function toolCall(id: string, approvalRequired: boolean): RunToolCallCheckpoint {
  return {
    providerCallId: id,
    toolName: `tool_${id}`,
    toolArguments: { id },
    toolArgumentsHash: `hash-${id}`,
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
    provider: "anthropic_messages",
    status: "approved",
    baseSnapshotRunId: "run-1",
    baseMessageCount: 2,
    continuationDelta: [],
    toolCalls,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}
