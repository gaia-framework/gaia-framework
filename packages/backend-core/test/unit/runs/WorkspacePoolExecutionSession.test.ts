import { WorkspaceLifecycleBusyError } from '../../../src/shared/domain/errors/WorkspaceLifecycleBusyError.js';
import { poolHeldCapacityMessage } from '../../../src/shared/domain/errors/WorkspaceCapacityFullError.js';
import type { WorkspaceRun } from '../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import assert from 'node:assert/strict';
import { RunExecutionSessionFactoryImpl } from '../../../src/core/application/services/runs/RunExecutionSessionFactoryImpl.js';
import { AesGcmRunApprovalContinuationProtector } from '../../../src/core/infrastructure/services/runs/approval/AesGcmRunApprovalContinuationProtector.js';
import type { RunContinuationState } from '../../../src/core/domain/models/runs/RunContinuationState.js';
import type { RunApprovalCheckpoint } from '../../../src/core/domain/models/runs/RunApproval.js';
import { RunRecoveryRequiredError } from '../../../src/core/domain/errors/RunRecoveryRequiredError.js';

const binding = { provider: 'openai_responses' as const, model: 'fixture', codecVersion: 1 };
const input = {
  authority: { runId: 'run-1', ownerId: 'owner-1' }, userId: 'user-1',
  settings: { durable: true, maxToolCallRounds: null, context: { mode: 'auto' as const } },
  signal: new AbortController().signal,
};

function fixture(getRun?: (id: string) => Promise<Partial<WorkspaceRun> | null>) {
  let state: RunContinuationState | null = null;
  const encryptionKey = 'ab'.repeat(32);
  let checkpoint: RunApprovalCheckpoint | null = null;
  const factory = new RunExecutionSessionFactoryImpl({
    get: async () => state && structuredClone(state),
    save: async value => {
      state = structuredClone({ ...value, revision: value.revision + 1 });
      return state;
    },
  }, { getActiveCheckpointForRun: async () => checkpoint } as never,
  new AesGcmRunApprovalContinuationProtector({ getOptionalString: () => encryptionKey } as never), {
    storeStructuredMedia: async (value: unknown) => value,
    resolveStructuredMedia: async (value: unknown) => value,
  } as never, undefined, undefined, undefined, undefined, getRun ? { getRun } as never : undefined);
  const adapter = {
    contextWindowTokens: 100, reservedOutputTokens: 10,
    countTokens: async (items: readonly string[]) => items.length * 10,
    compact: async () => ['summary of completed work', 'recent exchange'],
  };

  function saveCheckpoint(value: Pick<RunApprovalCheckpoint, 'id' | 'consumedRounds'> & Partial<RunApprovalCheckpoint>) {
    const now = new Date();
    checkpoint = {
      kind: 'execution', runId: input.authority.runId, approvalRequestId: null, provider: binding.provider,
      status: 'executing', baseSnapshotRunId: input.authority.runId, baseMessageCount: 1,
      continuationDelta: [], toolCalls: [], createdAt: now, updatedAt: now, ...value,
    };
  }

  return { factory, adapter, state: () => state!, checkpoint: saveCheckpoint };
}

describe('Durable pooled workspace admission', () => {
  it('stops checking sibling starts at the first queued workspace in checkpoint order', async () => {
    const reads: string[] = [];
    const f = fixture(async id => {
      reads.push(id);
      return { id, userId: input.userId, parentRunId: input.authority.runId,
        durable: true, runnerProvider: 'kubernetes', status: 'queued' };
    });
    f.checkpoint({ id: 'two-starts', durableExecution: true, consumedRounds: 1,
      toolCalls: ['first', 'second'].map(id => ({
        providerCallId: id, toolName: 'workspace_run_start', toolArguments: {}, toolArgumentsHash: 'ab'.repeat(32),
        approvalRequired: false, approvalStatus: 'not_required', executionStatus: 'succeeded',
        output: { status: 'queued', runnerProvider: 'kubernetes', runId: id },
      })),
    });

    await assert.rejects(f.factory.create(input), WorkspaceLifecycleBusyError);
    assert.deepEqual(reads, ['first']);
  });

  it('resumes a queued start retired for self-held capacity with an identified notice and the original receipt', async () => {
    const refusal = { id: 'workspace-never-issued', userId: input.userId, parentRunId: input.authority.runId,
      durable: true, runnerProvider: 'kubernetes', status: 'retained', generation: 0, storageProvisioned: false,
      lastError: poolHeldCapacityMessage } satisfies Partial<WorkspaceRun>;
    let current: Partial<WorkspaceRun> = refusal;
    const f = fixture(async id => id === refusal.id ? current : null);
    await (await f.factory.create(input)).prepareRequest(binding, ['initial prompt'], f.adapter);
    const receipt = { status: 'queued', runnerProvider: 'kubernetes', runId: refusal.id };
    const savedReceipt = structuredClone(receipt);
    f.checkpoint({ id: 'legacy-pool-wait', durableExecution: true, consumedRounds: 1, toolCalls: [{
      providerCallId: 'start-1', toolName: 'workspace_run_start', toolArguments: {}, toolArgumentsHash: 'ab'.repeat(32),
      approvalRequired: false, approvalStatus: 'not_required', executionStatus: 'succeeded', output: receipt,
    }] });
    const resumed = await f.factory.create(input);
    const history = ['original queued receipt'];
    assert.deepEqual(await resumed.prepareRequest(binding, history, f.adapter), history);
    assert(resumed.workspaceAdmissionNotice?.includes(refusal.id));
    assert.equal(resumed.declinedWorkspaceStart('legacy-pool-wait', 'start-1'), refusal.id);
    assert.equal(resumed.declinedWorkspaceStart('another-checkpoint', 'start-1'), undefined);
    assert.equal(resumed.declinedWorkspaceStart('legacy-pool-wait', 'another-call'), undefined);
    assert.equal(resumed.toolRoundBudget.consumed, 1);
    assert.equal(f.state().checkpointId, 'legacy-pool-wait');
    assert.deepEqual(receipt, savedReceipt);
    for (const mismatch of [
      { userId: 'other-owner' }, { parentRunId: 'other-run' }, { lastError: 'another retention reason' },
      { runnerId: 'possibly-running' }, { generation: 1 }, { storageProvisioned: true },
    ]) {
      current = { ...refusal, ...mismatch };
      await assert.rejects(f.factory.create(input), RunRecoveryRequiredError);
    }
  });

  it('waits at the original successful pool start across workers without consuming a model or tool round', async () => {
    const workspace: Pick<WorkspaceRun, 'id'> & Partial<WorkspaceRun> = { id: 'workspace', userId: input.userId, parentRunId: input.authority.runId,
      durable: true, runnerProvider: 'kubernetes', status: 'queued' };
    const f = fixture(async id => id === workspace.id ? workspace : null);
    const original = await f.factory.create(input);
    await original.prepareRequest(binding, ['initial prompt'], f.adapter);
    const before = structuredClone(f.state());
    const receipt = { status: 'queued', runnerProvider: 'kubernetes', runId: workspace.id };
    f.checkpoint({
      id: 'pool-start', durableExecution: true, consumedRounds: 1,
      toolCalls: [{
        providerCallId: 'start-1', toolName: 'workspace_run_start', toolArguments: {}, toolArgumentsHash: 'ab'.repeat(32),
        approvalRequired: false, approvalStatus: 'not_required', executionStatus: 'succeeded', output: receipt,
      }],
    });

    await assert.rejects(original.prepareRequest(binding, ['continuation with original result'], f.adapter), WorkspaceLifecycleBusyError);
    assert(original.workspaceAdmissionError instanceof WorkspaceLifecycleBusyError);
    workspace.status = 'starting';
    await assert.rejects(f.factory.create(input), WorkspaceLifecycleBusyError);
    assert.deepEqual(f.state(), before);

    const cancelled = new AbortController();
    cancelled.abort();
    await assert.rejects(f.factory.create({ ...input, signal: cancelled.signal }), { name: 'AbortError' });
    workspace.status = 'running';
    workspace.runnerId = 'confirmed-writer';
    workspace.userId = 'another-owner';
    await assert.rejects(f.factory.create(input), RunRecoveryRequiredError);
    workspace.userId = input.userId;
    const resumed = await f.factory.create(input);
    assert.equal(resumed.toolRoundBudget.consumed, 1);
    const after = ['continuation with original result'];
    assert.deepEqual(await resumed.prepareRequest(binding, after, f.adapter), after);
    assert.equal(f.state().checkpointId, 'pool-start');
    assert.equal(f.state().rounds, 1);
  });

});
