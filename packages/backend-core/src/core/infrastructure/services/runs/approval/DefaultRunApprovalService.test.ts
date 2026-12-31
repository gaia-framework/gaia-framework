import assert from 'node:assert/strict';
import { WorkspaceToolPreparationPending } from '../../../../../shared/infrastructure/persistence/WorkspaceToolClaimGate.js';
import { AIExecutionFailure, createAIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import { OperationCancelledError } from '../../../../domain/errors/OperationCancelledError.js';
import { RunRecoveryRequiredError } from '../../../../domain/errors/RunRecoveryRequiredError.js';
import type { RunExecutionSnapshotRepository } from '../../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js';
import type { RunRepository } from '../../../../domain/ports/repositories/runs/RunRepository.js';
import type { RunExecutionSnapshot } from '../../../../domain/models/runs/RunExecutionSnapshot.js';
import { expect } from "chai";
import sinon from "sinon";
import { DefaultRunApprovalService } from "./DefaultRunApprovalService.js";
import type { RunToolInvocationLifecycle } from '../../../../domain/services/runs/RunToolInvocationLifecycle.js';
import type { RunApprovalCheckpoint, RunToolCallCheckpoint, RunToolCallExecutionResult, RunApprovalVoiceChildAuthority } from '../../../../domain/models/runs/RunApproval.js';
import { ApprovalCheckpointToolExecutionCoordinator } from './ApprovalCheckpointToolExecutionCoordinator.js';
import { encodeSubagentJoinObservation, readSubagentCompletion, readSubagentJoinObservation, SUBAGENT_COMPLETION_PROVIDER } from '../../../../domain/services/runs/SubagentJoinContinuation.js';
import { RunToolResultTool } from '../../../ai/tools/implementations/run-results/RunToolResultTool.js';
import { MemoryTool } from '../../../ai/tools/implementations/memories/MemoryTool.js';
import { MemoryToolService } from '../../../ai/tools/implementations/memories/MemoryToolService.js';
import { PreparedImageLayers } from '../../../../application/services/media/PreparedImageLayers.js';
import { ImageEditingTool } from '../../../ai/tools/implementations/images/ImageEditingTool.js';
import { ImageEditingAppServiceImpl } from '../../../../application/services/media/ImageEditingAppServiceImpl.js';
import { ConfigService } from '@gaia-framework/config';

const makeConfigService = () => ({
  getOptional: sinon.stub().callsFake((key: string) => {
    if (key === "toolApprovals.enabled")
      return true;

    if (key === "toolApprovals.functions.requires_approval") {
      return {
        mode: "always",
        approvalCategory: "write_action",
        summary: "Approve write action",
      };
    }
    if (key === "toolApprovals.functions.safe_lookup") {
      return { mode: "allow" };
    }

    return undefined;
  }),
});

const makeRepository = () => ({
  assertVoiceChildApprovalAuthority: sinon.stub().resolves(),
  createApprovalWithCheckpoint: sinon.stub().resolves(),
  createVoiceContextCheckpoint: sinon.stub().resolves(),
  findRequestForApprovalBatch: sinon.stub().resolves(null),
  getCheckpointById: sinon.stub().resolves(null),
  getPendingRequestForRun: sinon.stub().resolves(null),
  getActiveCheckpointForRun: sinon.stub().resolves(null),
  getLatestCheckpointForRun: sinon.stub().resolves(null),
  deferCheckpointToolCalls: sinon.stub().resolves(),
  getToolCallCheckpointsForRun: sinon.stub().resolves([]),
  getRequestById: sinon.stub().resolves(null),
  markRequestDecided: sinon.stub().resolves(null),
  updateCheckpoint: sinon.stub().callsFake(async (checkpoint) => checkpoint),
  markCheckpointExecuting: sinon.stub().resolves(null),
  markCheckpointConsumedAndClearContinuation: sinon.stub().resolves(null),
  cancelActiveCheckpointAndClearContinuation: sinon.stub().resolves(),
  claimCheckpointToolCallsForExecution: sinon.stub().resolves([]),
  recordCheckpointToolCallResults: sinon.stub().callsFake(async (checkpointId, results) => ({ checkpointId, results })),
});

const makeService = (
  continuationProtector?: {
    protect: sinon.SinonStub;
    unprotect: sinon.SinonStub;
  },
  lifecycle?: RunToolInvocationLifecycle,
  snapshots?: RunExecutionSnapshotRepository,
  runs?: RunRepository,
) => {
  const configService = makeConfigService();
  const repository = makeRepository();
  const toolRegistry = {
    getApprovalPolicyForFunction: sinon.stub().returns(undefined),
    prepareArguments: sinon.stub().callsFake(async (_name, args) => args),
    getArgumentDisplayPolicyForFunction: sinon.stub().returns(undefined),
    getAllSchemas: sinon.stub().returns([]),
    getSchemasForReferences: sinon.stub().callsFake((references: readonly string[]) => (
      references.map(name => ({ name }))
    )),
  };
  const contentMediaService = {
    storeStructuredMedia: sinon.stub().callsFake(async (value) => value),
    resolveStructuredMedia: sinon.stub().callsFake(async (value) => value),
    storeDisplayMedia: sinon.stub().callsFake(async (value) => value),
    resolveDisplayMedia: sinon.stub().callsFake(async (value) => value),
  };

  const service = new DefaultRunApprovalService(
    configService as any,
    repository as any,
    toolRegistry as any,
    contentMediaService as any,
    continuationProtector as any,
    lifecycle,
    undefined,
    snapshots,
    runs,
  );

  return {
    service,
    configService,
    repository,
    toolRegistry,
    contentMediaService
  };
};

describe("DefaultRunApprovalService", () => {
  it('requires the matching child decision and final realtime authorization before resumption', async () => {
    const { service, repository } = makeService();
    const checkpoint = { id: 'checkpoint', runId: 'run', approvalRequestId: 'request', status: 'approved' } as RunApprovalCheckpoint;
    const request = { id: 'request', runId: 'run', userId: 'user', checkpointId: 'checkpoint', status: 'approved' };
    for (const ready of [undefined, false, true]) {
      repository.getRequestById.resolves({ ...request, metadata: {
        decisionAudit: { source: 'realtime' }, voiceChildDispatchReady: ready,
      } });
      expect(await service.canResumeChildApproval(checkpoint, 'user')).to.equal(ready === true);
    }
    repository.getRequestById.resolves(request);
    expect(await service.canResumeChildApproval(checkpoint, 'user')).to.equal(true);
    expect(await service.canResumeChildApproval(checkpoint, 'other')).to.equal(false);
    expect(await service.canResumeChildApproval({ ...checkpoint, id: 'other' }, 'user')).to.equal(false);
    expect(await service.canResumeChildApproval({ ...checkpoint, status: 'rejected' }, 'user')).to.equal(false);
  });

  function terminalPublicationFixture() {
    const lifecycle = { publish: sinon.stub().resolves(), publishCheckpointResults: sinon.stub().resolves(), recover: sinon.stub() };
    const { service, repository, contentMediaService } = makeService(undefined, lifecycle);
    const checkpoint: RunApprovalCheckpoint = {
      id: 'settlement', runId: 'run', approvalRequestId: 'approval', provider: 'openai_responses',
      status: 'executing', durableExecution: true, baseSnapshotRunId: 'run', baseMessageCount: 0,
      continuationDelta: [], createdAt: new Date(0), updatedAt: new Date(0),
      toolCalls: [{ providerCallId: 'call', toolName: 'workspace_gui_run_start', toolArguments: {}, toolArgumentsHash: 'hash',
        approvalRequired: false, approvalStatus: 'not_required', executionStatus: 'executing' }],
    };
    repository.getCheckpointById.resolves(checkpoint);
    repository.getRequestById.resolves({ userId: 'owner' });

    return { service, repository, contentMediaService, lifecycle, checkpoint };
  }

  it('releases a quota-blocked claim when the execution aborts without claiming the tool again', async () => {
    const { service, repository } = makeService();
    const controller = new AbortController();
    repository.claimCheckpointToolCallsForExecution.rejects(new WorkspaceToolPreparationPending());
    const waiting = service.claimCheckpointToolCallsForExecution('checkpoint', ['tool'], undefined, controller.signal);
    await new Promise<void>(resolve => setImmediate(resolve));
    controller.abort(new Error('Run deadline reached'));
    await assert.rejects(waiting, { name: 'AbortError' });
    sinon.assert.calledOnce(repository.claimCheckpointToolCallsForExecution);
    await assert.rejects(service.claimCheckpointToolCallsForExecution('checkpoint', ['tool'], undefined, controller.signal),
      /Run deadline reached/);
    sinon.assert.calledOnce(repository.claimCheckpointToolCallsForExecution);
  });

  it('publishes the canonical committed terminal checkpoint before returning settlement', async () => {
    const f = terminalPublicationFixture();
    const canonical = { mediaId: 'stored-media' };
    f.contentMediaService.storeStructuredMedia.resolves(canonical);
    const stored: RunApprovalCheckpoint = { ...f.checkpoint,
      toolCalls: [{ ...f.checkpoint.toolCalls[0], executionStatus: 'succeeded', output: canonical }] };
    f.repository.recordCheckpointToolCallResults.resolves(stored);
    const result = await f.service.recordCheckpointToolCallResults('settlement', [{ providerCallId: 'call',
      executionStatus: 'succeeded', output: { source: 'original' } }]);
    assert.equal(result, stored);
    sinon.assert.callOrder(f.contentMediaService.storeStructuredMedia, f.repository.recordCheckpointToolCallResults,
      f.lifecycle.publishCheckpointResults);
    sinon.assert.calledOnceWithExactly(f.lifecycle.publishCheckpointResults, stored, ['call']);
  });

  it('repairs failed terminal publication from an identical stored settlement without another write or claim', async () => {
    const f = terminalPublicationFixture();
    const result = { providerCallId: 'call', executionStatus: 'succeeded' as const, output: { runId: 'workspace', status: 'running' } };
    const stored: RunApprovalCheckpoint = { ...f.checkpoint, toolCalls: [{ ...f.checkpoint.toolCalls[0], ...result }] };
    f.repository.recordCheckpointToolCallResults.resolves(stored);
    f.lifecycle.publishCheckpointResults.onFirstCall().rejects(new Error('event persistence unavailable'));
    await assert.rejects(f.service.recordCheckpointToolCallResults('settlement', [result]), /event persistence unavailable/);
    f.repository.getCheckpointById.resolves(stored);
    await f.service.recordCheckpointToolCallResults('settlement', [result]);
    sinon.assert.calledOnce(f.repository.recordCheckpointToolCallResults);
    sinon.assert.calledTwice(f.lifecycle.publishCheckpointResults);
    sinon.assert.notCalled(f.repository.claimCheckpointToolCallsForExecution);
    f.lifecycle.publishCheckpointResults.resetHistory();
    await assert.rejects(f.service.recordCheckpointToolCallResults('settlement', [{ ...result, output: 'different' }]), /terminal output/);
    sinon.assert.notCalled(f.lifecycle.publishCheckpointResults);
  });

  it('does not publish a result whose checkpoint settlement failed', async () => {
    const f = terminalPublicationFixture();
    f.repository.recordCheckpointToolCallResults.rejects(new Error('settlement unavailable'));
    await assert.rejects(f.service.recordCheckpointToolCallResults('settlement', [{ providerCallId: 'call',
      executionStatus: 'failed', error: 'tool failed' }]), /settlement unavailable/);
    sinon.assert.notCalled(f.lifecycle.publishCheckpointResults);
  });

  it('repairs a missing terminal event on the normal stored-result coordinator and fenced consume path without replay', async () => {
    const f = terminalPublicationFixture();
    let stored: RunApprovalCheckpoint = { ...f.checkpoint, toolCalls: [{ ...f.checkpoint.toolCalls[0],
      executionStatus: 'pending' as RunToolCallCheckpoint['executionStatus'], toolArgumentsHash: f.service.hashToolArguments({}) }] };
    f.repository.getCheckpointById.callsFake(async () => stored);
    f.repository.getActiveCheckpointForRun.callsFake(async () => stored);
    f.repository.claimCheckpointToolCallsForExecution.resolves([{ ...stored.toolCalls[0], executionStatus: 'executing' }]);
    f.repository.recordCheckpointToolCallResults.callsFake(async (_id: string, results: RunToolCallExecutionResult[]) => {
      stored = { ...stored, toolCalls: [{ ...stored.toolCalls[0], ...results[0] }] };
      return stored;
    });
    f.repository.markCheckpointConsumedAndClearContinuation.callsFake(async () => stored);
    f.lifecycle.publishCheckpointResults.onFirstCall().rejects(new Error('terminal append unavailable'));
    const execute = sinon.stub().resolves({ version: 1, runId: 'df6152a4-60be-414e-bc5f-97dff18e28d0', status: 'running' });
    const coordinator = new ApprovalCheckpointToolExecutionCoordinator(f.service, { execute });
    const context = { userId: 'owner', runId: 'run', execution: { durable: true, maxToolCallRounds: null } };
    await assert.rejects(coordinator.resolveCheckpointToolCalls(stored, context), /terminal append unavailable/);
    assert.equal(stored.toolCalls[0].executionStatus, 'succeeded');
    const resumed = await coordinator.resolveCheckpointToolCalls(stored, context);
    assert.equal(resumed.checkpoint, stored);
    await f.service.markCheckpointConsumed(stored.id);
    sinon.assert.calledOnce(execute);
    sinon.assert.calledOnce(f.repository.recordCheckpointToolCallResults);
    sinon.assert.calledOnce(f.repository.claimCheckpointToolCallsForExecution);
    sinon.assert.calledTwice(f.lifecycle.publishCheckpointResults);
    assert.equal(f.lifecycle.publishCheckpointResults.lastCall.calledAfter(f.repository.markCheckpointConsumedAndClearContinuation.firstCall), true);
    sinon.assert.calledWithExactly(f.lifecycle.publishCheckpointResults, stored, ['call']);
  });

  it('requires a manual decision for a mandatory checkpoint even if Code delegates the session', async () => {
    const { service, repository } = makeService();
    repository.getRequestById.resolves({
      id: 'request',
      runId: 'run',
      userId: 'owner',
      checkpointId: 'standard',
      status: 'pending',
      gatedToolCalls: [],
      metadata: { mandatoryConfirmation: true },
    });
    await assert.rejects(
      service.approve('run', 'request', 'owner', { source: 'system', clientClass: 'gaia-code-session' }),
      /human decision/,
    );
    sinon.assert.notCalled(repository.markRequestDecided);
  });

  for (const status of ['approved', 'rejected'] as const)
    it(`forwards internal child ${status} authority without serializing it into decision audit`, async () => {
      const { service, repository } = makeService();
      const authority: RunApprovalVoiceChildAuthority = {
        sessionId: 'session',
        conversationId: 'conversation',
        epoch: 2,
        generation: 3,
        contextRevision: 9,
        parentDelegationId: 'parent-delegation',
        decisionDelegationId: 'decision-delegation',
        messageId: 'message',
        taskId: 'task',
        taskRevision: 2,
        parentRunId: 'parent',
        rootRunId: 'parent',
        childRunId: 'run',
        subagentId: 'worker',
        childConversationId: 'child-conversation',
        admissionSequence: 7,
        checkpointId: 'standard',
        fingerprint: 'fingerprint',
      };
      const checkpoint = completedStandardApproval();
      const request = {
        id: 'request',
        runId: 'run',
        userId: 'owner',
        checkpointId: checkpoint.id,
        status: 'pending',
        gatedToolCalls: []
      };

      repository.getRequestById.resolves(request);
      repository.getCheckpointById.resolves(checkpoint);
      repository.markRequestDecided.resolves({ ...request, status });
      const audit = { source: 'realtime' as const, voiceChildAuthority: authority };

      if (status === 'approved') await service.approve('run', 'request', 'owner', audit);
      else await service.reject('run', 'request', 'owner', audit);

      const committed = repository.markRequestDecided.firstCall.args[0];

      expect(committed.voiceChildAuthority).to.equal(authority);
      expect(committed.decisionAudit).not.to.have.property('voiceChildAuthority');
      expect(committed.decisionAudit.source).to.equal('realtime');
      await service.assertVoiceChildApprovalAuthority('run', 'request', 'owner', status, authority);
      sinon.assert.calledOnceWithExactly(repository.assertVoiceChildApprovalAuthority,
        { runId: 'run', approvalRequestId: 'request', userId: 'owner', status, authority });
    });

  function completedStandardApproval(): RunApprovalCheckpoint {
    return {
      id: 'standard',
      runId: 'run',
      approvalRequestId: 'request',
      durableExecution: true,
      provider: 'chat_completions',
      status: 'executing',
      baseSnapshotRunId: 'run',
      baseMessageCount: 0,
      continuationDelta: [],
      toolCalls: [{
        providerCallId: 'call',
        toolName: 'requires_approval',
        toolArguments: {},
        toolArgumentsHash: 'hash',
        approvalRequired: true,
        approvalStatus: 'approved',
        executionStatus: 'succeeded'
      }],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }

  for (const decision of ['approved', 'rejected'] as const)
    it(`permits ${decision} durable standard approval finalization without changing its retained boundary`, async () => {
      const { service, repository } = makeService();
      const checkpoint = completedStandardApproval();

      checkpoint.toolCalls[0] = {
        ...checkpoint.toolCalls[0],
        approvalStatus: decision,
        executionStatus: decision === 'approved' ? 'succeeded' : 'skipped'
      };
      repository.getActiveCheckpointForRun.resolves(checkpoint);
      repository.getCheckpointById.resolves(checkpoint);
      repository.markCheckpointConsumedAndClearContinuation.resolves(checkpoint);
      const original = structuredClone(checkpoint);
      const authority = { runId: 'run', ownerId: 'worker' };

      await service.completeVoiceToolBatch('run', authority);

      sinon.assert.calledOnceWithExactly(repository.markCheckpointConsumedAndClearContinuation, checkpoint.id, authority);
      expect(checkpoint).to.deep.equal(original);
    });

  const invalidStandardApprovals: Array<[string, (checkpoint: RunApprovalCheckpoint) => void]> = [
    ['unknown kind', checkpoint => {
      Object.assign(checkpoint, { kind: 'unknown' });
    }],
    ['non-durable', checkpoint => {
      checkpoint.durableExecution = false;
    }],
    ['not executing', checkpoint => {
      checkpoint.status = 'approved';
    }],
    ['missing request', checkpoint => {
      checkpoint.approvalRequestId = null;
    }],
    ['empty request', checkpoint => {
      checkpoint.approvalRequestId = '';
    }],
    ['no gated call', checkpoint => {
      checkpoint.toolCalls[0].approvalRequired = false;
    }],
    ['undecided approval', checkpoint => {
      checkpoint.toolCalls[0].approvalStatus = 'pending';
    }],
    ['unrequired approval state', checkpoint => {
      checkpoint.toolCalls[0].approvalStatus = 'not_required';
    }],
    ['pending execution', checkpoint => {
      checkpoint.toolCalls[0].executionStatus = 'pending';
    }],
    ['executing tool', checkpoint => {
      checkpoint.toolCalls[0].executionStatus = 'executing';
    }],
    ['pending sibling', checkpoint => {
      checkpoint.toolCalls.push({ ...checkpoint.toolCalls[0], providerCallId: 'sibling', executionStatus: 'pending' });
    }],
    ['no calls', checkpoint => {
      checkpoint.toolCalls = [];
    }],
  ];

  for (const [reason, invalidate] of invalidStandardApprovals)
    it(`blocks standard approval finalization with ${reason}`, async () => {
      const { service, repository } = makeService();
      const checkpoint = completedStandardApproval();

      invalidate(checkpoint);
      repository.getActiveCheckpointForRun.resolves(checkpoint);

      await assert.rejects(service.completeVoiceToolBatch('run', { runId: 'run', ownerId: 'worker' }),
        /Resume the pending voice tool batch before starting another/);

      sinon.assert.notCalled(repository.markCheckpointConsumedAndClearContinuation);
    });

  it('parks unreadable protected continuations without masking cancellation', async () => {
    const protector = { protect: sinon.stub(), unprotect: sinon.stub() };
    const { service, contentMediaService } = makeService(protector);
    const checkpoint = { durableExecution: true } as RunApprovalCheckpoint;
    const binding = { version: 2 as const, model: 'model', codecVersion: 1 };

    protector.unprotect.throws(new Error('Sensitive decryption details'));

    await assert.rejects(service.resolveProviderContinuation(checkpoint, binding), {
      name: 'RunContextManagementError',
      code: 'context_management_failed',
      reason: 'continuation_unavailable',
    });

    sinon.assert.notCalled(contentMediaService.resolveStructuredMedia);

    protector.unprotect.returns({ invalid: 'codec output' });

    await assert.rejects(service.resolveProviderContinuation(checkpoint, binding), {
      name: 'RunContextManagementError', reason: 'invalid_compaction',
    });

    const cancellation = new Error('Aborted');

    cancellation.name = 'AbortError';
    protector.unprotect.throws(cancellation);

    await assert.rejects(service.resolveProviderContinuation(checkpoint, binding), error => error === cancellation);
  });

  it('retrieves terminal originals only for the owning durable Run', async () => {
    const runs = { getById: sinon.stub().resolves({ userId: 'owner' }) };
    const { service, repository, contentMediaService } = makeService(undefined, undefined, undefined, runs as unknown as RunRepository);
    const output = { text: 'x'.repeat(100_000), media: { mediaId: 'owned' } };

    repository.getCheckpointById.resolves({
      runId: 'run',
      durableExecution: true,
      toolCalls: [{ providerCallId: 'call', executionStatus: 'succeeded', output }]
    });

    assert.equal(await service.getOwnedToolResult('run', 'other-user', 'checkpoint', 'call'), null);

    sinon.assert.notCalled(repository.getCheckpointById);

    assert.equal((await service.getOwnedToolResult('run', 'owner', 'checkpoint', 'call'))?.output, output);
    sinon.assert.calledOnceWithExactly(contentMediaService.resolveStructuredMedia, output, 'delivery', 'owner');

    repository.getCheckpointById.resolves({ runId: 'different-run', durableExecution: true, toolCalls: [] });

    assert.equal(await service.getOwnedToolResult('run', 'owner', 'checkpoint', 'call'), null);
  });

  it('pages canonical media references without mixing newly signed delivery URLs', async () => {
    const runs = { getById: sinon.stub().resolves({ userId: 'owner' }) };
    const { service, repository, contentMediaService } = makeService(undefined, undefined, undefined, runs as unknown as RunRepository);
    const output = { text: 'retained 🙂 result', media: { type: 'image', mediaId: 'owned-media' } };
    repository.getCheckpointById.resolves({
      runId: 'run', durableExecution: true,
      toolCalls: [{ providerCallId: 'call', executionStatus: 'succeeded', output }]
    });
    contentMediaService.resolveStructuredMedia.onFirstCall().resolves({ ...output, media: { url: 'https://media.test/image?signature=first' } });
    contentMediaService.resolveStructuredMedia.onSecondCall().resolves({ ...output, media: { url: 'https://media.test/image?signature=other' } });
    const tool = new RunToolResultTool(service.getOwnedToolResultForDelivery.bind(service));
    const context = { userId: 'owner', runId: 'run', execution: { durable: true, maxToolCallRounds: null } };
    const reference = { runId: 'run', checkpointId: 'checkpoint', providerCallId: 'call' };
    let offset = 0;
    let reconstructed = '';

    for (; ;) {
      const page = await tool.read({ ...reference, offset, limit: 7 }, 'owner', context);

      assert.ok('content' in page);
      reconstructed += page.content;

      if (!page.hasMore) break;

      offset = page.nextOffset;
    }

    assert.equal(reconstructed, JSON.stringify(output));
    sinon.assert.notCalled(contentMediaService.resolveStructuredMedia);

    const firstDelivery = await service.getOwnedToolResult('run', 'owner', 'checkpoint', 'call');
    const secondDelivery = await service.getOwnedToolResult('run', 'owner', 'checkpoint', 'call');

    assert.notDeepEqual(firstDelivery?.output, secondDelivery?.output);

    assert.equal(await service.getOwnedToolResult('run', 'other-user', 'checkpoint', 'call', 'canonical'), null);

    sinon.assert.calledTwice(contentMediaService.resolveStructuredMedia);
  });

  for (const toolName of ['subagent_wait', 'subagent_update'])
    it(`recovers the original interrupted ${toolName} claim only during admitted delegated recovery`, async () => {
      const snapshots = { getByRunId: sinon.stub().resolves({ input: { runId: 'parent', userId: 'owner', subagentCoordination: true } }) };
      const { service, repository } = makeService(undefined, undefined, snapshots as unknown as RunExecutionSnapshotRepository);
      const call: RunToolCallCheckpoint = {
        providerCallId: 'original-call',
        toolName,
        toolArguments: { message: 'Original update' },
        toolArgumentsHash: 'original-hash',
        approvalRequired: false,
        approvalStatus: 'not_required',
        executionStatus: 'executing'
      };
      const checkpoint = {
        id: 'checkpoint',
        runId: 'parent',
        kind: 'subagent',
        status: 'executing',
        approvalRequestId: null,
        toolCalls: [call]
      } as RunApprovalCheckpoint;

      repository.getActiveCheckpointForRun.resolves(checkpoint);
      const recovered = { ...checkpoint, toolCalls: [{ ...call, executionStatus: 'pending' }] };

      repository.getCheckpointById.resolves(recovered);

      assert.equal(await service.getActiveCheckpointForRun('parent'), checkpoint);
      sinon.assert.notCalled(repository.deferCheckpointToolCalls);
      assert.equal(await service.getActiveCheckpointForRun('parent', true), recovered);
      sinon.assert.calledOnceWithExactly(repository.deferCheckpointToolCalls, 'checkpoint', ['original-call']);
      assert.deepEqual(recovered.toolCalls[0], { ...call, executionStatus: 'pending' });
    });

  for (const excluded of ['arbitrary', 'stop', 'approval', 'approval_checkpoint', 'unadmitted', 'wrong_snapshot', 'terminal', 'consumed_checkpoint'])
    it(`does not reset an uncertain or ineligible coordination claim (${excluded})`, async () => {
      const snapshots = {
        getByRunId: sinon.stub().resolves({
          input: {
            runId: excluded === 'wrong_snapshot' ? 'other' : 'parent',
            userId: 'owner',
            subagentCoordination: excluded !== 'unadmitted'
          }
        })
      };
      const { service, repository } = makeService(undefined, undefined, snapshots as unknown as RunExecutionSnapshotRepository);
      const call: RunToolCallCheckpoint = {
        providerCallId: 'original-call',
        toolName: excluded === 'arbitrary' ? 'external_write' : excluded === 'stop' ? 'subagent_stop' : 'subagent_wait',
        toolArguments: {},
        toolArgumentsHash: 'original-hash',
        approvalRequired: excluded === 'approval',
        approvalStatus: excluded === 'approval' ? 'approved' : 'not_required',
        executionStatus: excluded === 'terminal' ? 'succeeded' : 'executing'
      };
      const checkpoint = {
        id: 'checkpoint',
        runId: 'parent',
        kind: 'subagent',
        status: excluded === 'consumed_checkpoint' ? 'consumed' : 'executing',
        approvalRequestId: excluded === 'approval_checkpoint' ? 'approval' : null,
        toolCalls: [call]
      } as RunApprovalCheckpoint;

      repository.getActiveCheckpointForRun.resolves(checkpoint);

      assert.equal(await service.getActiveCheckpointForRun('parent', true), checkpoint);
      sinon.assert.notCalled(repository.deferCheckpointToolCalls);
    });

  it('keeps an uncertain arbitrary sibling fenced when recovering a safe coordination claim', async () => {
    const snapshots = { getByRunId: sinon.stub().resolves({ input: { runId: 'parent', userId: 'owner', subagentCoordination: true } }) };
    const { service, repository } = makeService(undefined, undefined, snapshots as unknown as RunExecutionSnapshotRepository);
    const call = (toolName: string): RunToolCallCheckpoint => ({
      providerCallId: toolName,
      toolName,
      toolArguments: {},
      toolArgumentsHash: service.hashToolArguments({}),
      approvalRequired: false,
      approvalStatus: 'not_required',
      executionStatus: 'executing'
    });
    const checkpoint = {
      id: 'mixed',
      runId: 'parent',
      kind: 'subagent',
      status: 'executing',
      approvalRequestId: null,
      toolCalls: [call('subagent_wait'), call('external_write')]
    } as RunApprovalCheckpoint;

    repository.getActiveCheckpointForRun.resolves(checkpoint);
    const recovered = {
      ...checkpoint,
      toolCalls: [{ ...checkpoint.toolCalls[0], executionStatus: 'pending' as const }, checkpoint.toolCalls[1]]
    };

    repository.getCheckpointById.resolves(recovered);
    const current = await service.getActiveCheckpointForRun('parent', true);

    sinon.assert.calledOnceWithExactly(repository.deferCheckpointToolCalls, 'mixed', ['subagent_wait']);
    repository.claimCheckpointToolCallsForExecution.resolves([checkpoint.toolCalls[0]]);
    const execute = sinon.stub().resolves({ kind: 'progress', reports: [] });
    const execution = new ApprovalCheckpointToolExecutionCoordinator(service, { execute });

    await assert.rejects(execution.resolveCheckpointToolCalls(current!, { userId: 'owner', runId: 'parent' }), error => error instanceof RunRecoveryRequiredError);
    sinon.assert.calledOnce(execute);
    assert.equal(execute.firstCall.args[0].toolName, 'subagent_wait');
    assert.equal(current!.toolCalls[1].executionStatus, 'executing');
  });

  it('commits cancellation before publishing only proved unclaimed invocation outcomes', async () => {
    const lifecycle = {
      publish: sinon.stub().resolves(),
      publishCheckpointResults: sinon.stub().resolves(),
      recover: sinon.stub()
    };
    const { service, repository } = makeService(undefined, lifecycle);
    const checkpoint = {
      id: 'cancel-checkpoint',
      runId: 'run-1',
      provider: 'openai_responses' as const,
      toolCalls: [
        {
          providerCallId: 'unclaimed',
          toolName: 'safe_lookup',
          toolArguments: {},
          toolArgumentsHash: 'hash',
          approvalRequired: false,
          approvalStatus: 'not_required' as const,
          executionStatus: 'skipped' as const,
          error: { code: 'tool_call_cancelled_before_execution' }
        },
        {
          providerCallId: 'claimed',
          toolName: 'safe_lookup',
          toolArguments: {},
          toolArgumentsHash: 'hash',
          approvalRequired: false,
          approvalStatus: 'not_required' as const,
          executionStatus: 'executing' as const
        }]
    };

    repository.getToolCallCheckpointsForRun.resolves([checkpoint]);

    await service.cancelActiveCheckpoint('run-1');

    sinon.assert.callOrder(
      repository.cancelActiveCheckpointAndClearContinuation,
      repository.getToolCallCheckpointsForRun,
      lifecycle.publishCheckpointResults
    );
    sinon.assert.calledOnceWithExactly(lifecycle.publishCheckpointResults, checkpoint, ['unclaimed']);

    repository.cancelActiveCheckpointAndClearContinuation.rejects(new Error('storage unavailable'));
    lifecycle.publishCheckpointResults.resetHistory();

    await assert.rejects(service.cancelActiveCheckpoint('run-1'), /storage unavailable/);

    sinon.assert.notCalled(lifecycle.publishCheckpointResults);
  });

  it('retries cancellation publication from consumed checkpoints after the DAO committed', async () => {
    const lifecycle = {
      publish: sinon.stub().resolves(),
      publishCheckpointResults: sinon.stub().onFirstCall().rejects(new Error('event persistence unavailable')),
      recover: sinon.stub(),
    };

    lifecycle.publishCheckpointResults.onSecondCall().resolves();

    const { service, repository } = makeService(undefined, lifecycle);
    const now = new Date();
    const checkpoint: RunApprovalCheckpoint = {
      id: 'consumed-checkpoint',
      runId: 'run-1',
      approvalRequestId: null,
      provider: 'openai_responses',
      status: 'consumed',
      baseSnapshotRunId: 'run-1',
      baseMessageCount: 0,
      continuationDelta: [],
      createdAt: now,
      updatedAt: now,
      consumedAt: now,
      toolCalls: [{
        providerCallId: 'cancelled-call',
        toolName: 'safe_lookup',
        toolArguments: {},
        toolArgumentsHash: 'hash',
        approvalRequired: false,
        approvalStatus: 'not_required',
        executionStatus: 'skipped',
        error: { code: 'tool_call_cancelled_before_execution' }
      }],
    };
    let committed = false;

    repository.cancelActiveCheckpointAndClearContinuation.callsFake(async () => {
      committed = true;
    });
    repository.getToolCallCheckpointsForRun.callsFake(async () => {
      assert.equal(committed, true);

      return [checkpoint];
    });

    await assert.rejects(service.cancelActiveCheckpoint('run-1'), /event persistence unavailable/);

    assert.equal(committed, true, 'Publication failure does not undo durable cancellation');

    await service.cancelActiveCheckpoint('run-1');

    sinon.assert.calledTwice(repository.cancelActiveCheckpointAndClearContinuation);
    sinon.assert.calledTwice(repository.getToolCallCheckpointsForRun);
    sinon.assert.calledTwice(lifecycle.publishCheckpointResults);

    for (const call of lifecycle.publishCheckpointResults.getCalls())
      assert.deepEqual(call.args, [checkpoint, ['cancelled-call']]);

    sinon.assert.notCalled(repository.claimCheckpointToolCallsForExecution);
    sinon.assert.notCalled(repository.markCheckpointExecuting);
    sinon.assert.notCalled(repository.recordCheckpointToolCallResults);
    sinon.assert.notCalled(lifecycle.publish);
  });

  const voiceBatch = {
    voiceTaskCoordination: true as const,
    runId: 'voice-run',
    userId: 'owner',
    provider: 'openai_responses' as const,
    baseSnapshotRunId: 'voice-run',
    baseMessageCount: 1,
    continuationDelta: [],
    toolCalls: [{ providerCallId: 'call', toolName: 'safe_lookup', toolArguments: {} }],
  };

  function snapshotFixture() {
    const snapshot: RunExecutionSnapshot = {
      runId: 'voice-run',
      createdAt: new Date(),
      updatedAt: new Date(),
      input: {
        runId: 'voice-run',
        userId: 'owner',
        conversationId: 'conversation',
        triggerMessageId: 'input',
        model: 'test/model',
        instructions: 'Test',
        trimmedMessageHistory: [],
        voice: { sessionId: 'session', taskId: 'task', contextRevision: 3 },
      },
    };
    const snapshots = {
      save: sinon.stub().resolves(),
      getByRunId: sinon.stub().resolves(snapshot),
      deleteByRunId: sinon.stub().resolves(),
      listRecoverableRuns: sinon.stub().resolves([]),
      deleteTerminalSnapshotsOlderThan: sinon.stub().resolves(0),
    } satisfies RunExecutionSnapshotRepository;

    return { snapshot, snapshots };
  }

  it('requires approval before sending an image for layer extraction even when optional approvals are off', async () => {
    const { snapshot, snapshots } = snapshotFixture();
    snapshots.getByRunId.resolves({ ...snapshot, input: { ...snapshot.input, voice: undefined } });
    const { service, configService, toolRegistry } = makeService(undefined, undefined, snapshots);
    const editing = sinon.createStubInstance(ImageEditingAppServiceImpl);
    editing.getCapabilities.returns({ enabled: true, defaultModel: 'ideogram/ideogram-4-6', models: [], limits: {} as never });
    const layers = sinon.createStubInstance(PreparedImageLayers);
    layers.models.returns([{
      id: 'ideogram/ideogram-4-6', displayName: 'Ideogram 4.6', provider: 'Ideogram',
      type: 'image', providerModel: 'ideogram-4-6', capabilities: { layerization: 'design' },
    }]);
    const tool = new ImageEditingTool(editing, sinon.createStubInstance(ConfigService), layers);
    toolRegistry.getApprovalPolicyForFunction.withArgs('layerize_image').returns(tool.getApprovalPolicy().layerize_image);
    configService.getOptional.withArgs('toolApprovals.enabled').returns(false);

    const evaluation = await service.evaluateToolCall({
      ...voiceBatch, voiceTaskCoordination: undefined, toolCallId: 'layers',
      toolName: 'layerize_image', toolArguments: { sourceMediaId: 'poster' },
    });
    assert.equal(evaluation.kind, 'approval_required');
    sinon.assert.notCalled(layers.prepare);
  });

  it('requires approval for the persisted source, mask and model even when ordinary tool approvals are disabled', async () => {
    const { snapshot, snapshots } = snapshotFixture();
    const selection = { maskMediaId: 'mask', maskSourceMediaId: 'source', model: 'bfl/flux-3.1-image' };
    snapshots.getByRunId.resolves({ ...snapshot, input: { ...snapshot.input, voice: undefined, imageEditSelection: selection } });
    const { service, repository, configService, toolRegistry } = makeService(undefined, undefined, snapshots);
    const editing = sinon.createStubInstance(ImageEditingAppServiceImpl);
    editing.getCapabilities.returns({ enabled: true, defaultModel: selection.model, models: [], limits: {} as never });
    const tool = new ImageEditingTool(editing, sinon.createStubInstance(ConfigService));
    toolRegistry.getApprovalPolicyForFunction.withArgs('edit_image').returns(tool.getApprovalPolicy().edit_image);
    configService.getOptional.withArgs('toolApprovals.enabled').returns(false);
    const args = { inputMediaIds: ['source'], prompt: 'Make the door blue' };
    const call = { ...voiceBatch, voiceTaskCoordination: undefined, toolCallId: 'edit', toolName: 'edit_image', toolArguments: args };
    const evaluation = await service.evaluateToolCall(call);
    assert.equal(evaluation.kind, 'approval_required');
    const bound = { ...args, ...selection };
    assert.deepEqual(evaluation.checkpoint.toolCalls[0].toolArguments, bound);
    assert.equal(evaluation.checkpoint.toolCalls[0].argumentsPrepared, true);
    assert.equal(evaluation.approvalRequest.gatedToolCalls[0].toolArgumentsHash, service.hashToolArguments(bound));
    assert.notEqual(evaluation.approvalRequest.gatedToolCalls[0].toolArgumentsHash, service.hashToolArguments(args));
    for (const bad of [{ ...args, model: 'different' }, { ...args, maskMediaId: 'other' }, { ...args, inputMediaIds: ['other'] }]) {
      await assert.rejects(service.evaluateToolCall({ ...call, toolArguments: bad }), { code: 'image_edit_selection_mismatch' });
    }
    sinon.assert.calledOnce(repository.createApprovalWithCheckpoint);
    snapshots.getByRunId.resolves(snapshot);
    await assert.rejects(service.evaluateToolCall({ ...call, toolArguments: bound }), { code: 'image_edit_selection_mismatch' });
    assert.deepEqual(await service.evaluateToolCall(call), { kind: 'allow' });

    const context = { userId: 'owner', runId: 'run', imageEditSelection: selection,
      conversation: { id: 'conversation', workingContext: { messageIds: ['trigger'] } },
      invocation: { providerToolCallId: 'edit', functionName: 'edit_image' } };
    await assert.rejects(tool.handle('edit_image', bound, 'owner', 'conversation', context), { code: 'image_edit_approval_required' });
    const approvedContext = { ...context, authorizeDispatch: sinon.stub().resolves() };
    await assert.rejects(tool.handle('edit_image', { ...bound, maskMediaId: 'substitute' }, 'owner', 'conversation', approvedContext),
      { code: 'image_edit_approval_required' });
    await tool.handle('edit_image', bound, 'owner', 'conversation', approvedContext);
    sinon.assert.calledOnceWithMatch(editing.edit, 'owner', bound, { authorizeDispatch: approvedContext.authorizeDispatch });
  });

  it('durably parks a first completion for REST-created workers without granting an approval or inventing tool calls', async () => {
    const { snapshot, snapshots } = snapshotFixture();

    snapshot.input.subagentCoordination = true;
    snapshot.input.voice = undefined;
    const { service, repository, contentMediaService } = makeService(undefined, undefined, snapshots);
    const proposed = {
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text: 'Proposed completion before child results' }]
    };

    const checkpoint = await service.suspendForSubagentJoin('voice-run', proposed);

    expect(checkpoint.kind).to.equal('subagent_join');
    expect(checkpoint.provider).to.equal(SUBAGENT_COMPLETION_PROVIDER);
    expect(checkpoint.status).to.equal('context_wait');
    expect(checkpoint.approvalRequestId).to.be.null;
    expect(checkpoint.toolCalls).to.deep.equal([]);
    expect(readSubagentCompletion(checkpoint.continuationDelta)).to.deep.equal(proposed);
    sinon.assert.calledOnceWithExactly(repository.createVoiceContextCheckpoint, checkpoint);
    sinon.assert.calledOnce(contentMediaService.storeStructuredMedia);
    sinon.assert.notCalled(repository.createApprovalWithCheckpoint);
  });

  it('refuses a first-completion join without the durable parent admission', async () => {
    const { snapshots } = snapshotFixture();
    const { service, repository } = makeService(undefined, undefined, snapshots);

    await assert.rejects(service.suspendForSubagentJoin('voice-run', { role: 'assistant', content: [] }), /admitted parent/);
    sinon.assert.notCalled(repository.createVoiceContextCheckpoint);
  });

  for (const provider of ['openai_responses', SUBAGENT_COMPLETION_PROVIDER] as const)
    it(`refreshes the delivery envelope for a subsequent ${provider} finalization boundary`, async () => {
      const { snapshot, snapshots } = snapshotFixture();

      snapshot.input.subagentCoordination = true;
      const { service, repository } = makeService(undefined, undefined, snapshots);
      const originalContinuation = [{ kind: 'opaque_provider_state', value: 'original signature' }];

      repository.getLatestCheckpointForRun.resolves({
        id: 'old-join',
        runId: 'voice-run',
        provider,
        kind: 'subagent_join',
        status: 'consumed',
        toolCalls: [],
        approvalRequestId: null,
        baseSnapshotRunId: 'voice-run',
        baseMessageCount: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        continuationDelta: encodeSubagentJoinObservation({
          continuation: originalContinuation,
          observation: 'Previous result',
          childRunIds: ['previous-child']
        }),
      } satisfies RunApprovalCheckpoint);

      const checkpoint = await service.suspendForSubagentJoin('voice-run', {
        role: 'assistant',
        content: [{ type: 'text', text: 'Next proposed completion' }],
      });

      expect(readSubagentJoinObservation(checkpoint.continuationDelta)).to.be.null;

      if (provider === SUBAGENT_COMPLETION_PROVIDER)
        expect(readSubagentCompletion(checkpoint.continuationDelta).content).to.deep.equal([{ type: 'text', text: 'Next proposed completion' }]);
      else
        expect(checkpoint.continuationDelta).to.deep.equal(originalContinuation);

      expect(checkpoint.status).to.equal('context_wait');
    });

  it('rejects a voice marker without an owned voice admission before storing any continuation', async () => {
    const { snapshot, snapshots } = snapshotFixture();
    const { service, repository, contentMediaService } = makeService(undefined, undefined, snapshots);
    const invalid = [
      null,
      { ...snapshot, input: { ...snapshot.input, voice: undefined } },
      { ...snapshot, input: { ...snapshot.input, userId: 'different-owner' } },
      { ...snapshot, input: { ...snapshot.input, runId: 'different-run' } },
    ];

    for (const value of invalid) {
      snapshots.getByRunId.resolves(value);

      await assert.rejects(service.evaluateToolCallBatch(voiceBatch), /owned voice Run snapshot/);
    }

    sinon.assert.notCalled(contentMediaService.storeStructuredMedia);
    sinon.assert.notCalled(repository.createApprovalWithCheckpoint);
    sinon.assert.notCalled(repository.createVoiceContextCheckpoint);
  });

  it('checkpoints an admitted voice batch even when ordinary tool approvals are disabled', async () => {
    const { snapshots } = snapshotFixture();
    const { service, repository, configService, toolRegistry } = makeService(undefined, undefined, snapshots);

    configService.getOptional.returns(undefined);

    assert.deepEqual(await service.evaluateToolCallBatch(voiceBatch), { kind: 'allow' });
    assert.equal(toolRegistry.prepareArguments.firstCall.args[4], 'voice-run');

    sinon.assert.calledOnceWithExactly(snapshots.getByRunId, 'voice-run');
    sinon.assert.calledOnce(repository.createVoiceContextCheckpoint);
    assert.equal(repository.createVoiceContextCheckpoint.firstCall.args[0].runId, 'voice-run');
  });

  for (const mode of ['subagentCoordination', 'subagentBudget'] as const) {
    it(`prepares and checkpoints ${mode} arguments with ordinary approvals disabled`, async () => {
      const { snapshot, snapshots } = snapshotFixture();
      snapshot.input[mode] = true;
      const { service, repository, configService, toolRegistry } = makeService(undefined, undefined, snapshots);
      const prepared = { accountId: 'captured-account', query: 'synthetic fixture' };
      toolRegistry.prepareArguments.resolves(prepared);
      configService.getOptional.returns(undefined);

      await service.evaluateToolCallBatch({ ...voiceBatch, voiceTaskCoordination: undefined, [mode]: true });

      sinon.assert.calledOnce(toolRegistry.prepareArguments);
      assert.equal(toolRegistry.prepareArguments.firstCall.args[4], mode === 'subagentBudget' ? undefined : voiceBatch.runId);
      sinon.assert.calledOnce(repository.createVoiceContextCheckpoint);
      const checkpoint = repository.createVoiceContextCheckpoint.firstCall.args[0];
      expect(checkpoint).to.include({ kind: 'subagent', approvalRequestId: null });
      expect(checkpoint.toolCalls[0]).to.include({ argumentsPrepared: true });
      expect(checkpoint.toolCalls[0].toolArguments).to.deep.equal(prepared);
      expect(checkpoint.toolCalls[0].toolArgumentsHash).to.equal(service.hashToolArguments(prepared));
      sinon.assert.notCalled(repository.createApprovalWithCheckpoint);
    });
  }

  it('keeps ordinary text tool evaluation independent of voice snapshots', async () => {
    const { snapshots } = snapshotFixture();

    snapshots.getByRunId.rejects(new Error('Voice snapshots must not be read'));
    const { service, repository, configService } = makeService(undefined, undefined, snapshots);

    configService.getOptional.returns(undefined);

    assert.deepEqual(
      await service.evaluateToolCallBatch({ ...voiceBatch, voiceTaskCoordination: undefined }),
      { kind: 'allow' }
    );

    sinon.assert.notCalled(snapshots.getByRunId);
    sinon.assert.notCalled(repository.createVoiceContextCheckpoint);
  });

  it('does not prepare an ordinary read batch that has no durable checkpoint', async () => {
    const { service, toolRegistry, repository } = makeService();

    const result = await service.evaluateToolCallBatch({
      ...voiceBatch, voiceTaskCoordination: undefined,
      toolCalls: [{ providerCallId: 'read', toolName: 'gmail_search', toolArguments: {} }],
    });

    assert.deepEqual(result, { kind: 'allow' });
    sinon.assert.notCalled(toolRegistry.prepareArguments);
    sinon.assert.notCalled(repository.createApprovalWithCheckpoint);
    sinon.assert.notCalled(repository.createVoiceContextCheckpoint);
  });

  it('rejects a failed preparation safely before creating approval or dispatch authority', async () => {
    const { service, toolRegistry, repository } = makeService();
    const original = Object.assign(new Error('private-account-and-body-sentinel'), { statusCode: 404 });
    toolRegistry.prepareArguments.rejects(original);

    await assert.rejects(service.evaluateToolCallBatch({
      ...voiceBatch, voiceTaskCoordination: undefined,
      toolCalls: [{ providerCallId: 'unprepared', toolName: 'requires_approval', toolArguments: {} }],
    }), error => {
      assert.ok(error instanceof AIExecutionFailure);
      assert.equal(error.code, 'tool_preparation_failed');
      assert.equal(error.retryable, false);
      assert.equal(error.cause, original);
      assert.match(error.message, /No tool operation was started for this request/);
      assert.doesNotMatch(error.message, /private-account-and-body-sentinel/);

      return true;
    });

    sinon.assert.notCalled(repository.createApprovalWithCheckpoint);
    sinon.assert.notCalled(repository.createVoiceContextCheckpoint);
    sinon.assert.notCalled(repository.claimCheckpointToolCallsForExecution);
  });

  it('preserves cancellation and existing typed execution failures during preparation', async () => {
    for (const original of [new OperationCancelledError(), createAIExecutionFailure('content_storage_unavailable')]) {
      const { service, toolRegistry, repository } = makeService();
      toolRegistry.prepareArguments.rejects(original);

      await assert.rejects(service.evaluateToolCallBatch({
        ...voiceBatch, voiceTaskCoordination: undefined,
        toolCalls: [{ providerCallId: 'unprepared', toolName: 'requires_approval', toolArguments: {} }],
      }), error => error === original);

      sinon.assert.notCalled(repository.createApprovalWithCheckpoint);
      sinon.assert.notCalled(repository.createVoiceContextCheckpoint);
      sinon.assert.notCalled(repository.claimCheckpointToolCallsForExecution);
    }
  });

  it('freezes read arguments in a mixed mandatory-send checkpoint with ordinary approvals disabled', async () => {
    const { service, toolRegistry, repository, configService } = makeService();
    configService.getOptional.withArgs('toolApprovals.enabled').returns(false);
    toolRegistry.getApprovalPolicyForFunction.withArgs('gmail_send').returns({ mode: 'always', mandatory: true });
    toolRegistry.prepareArguments.callsFake(async (name, args) => ({
      ...args,
      ...(name === 'gmail_search' ? { providerAccountId: 'account-a' } : { digest: 'approved-send' }),
    }));

    const result = await service.evaluateToolCallBatch({
      ...voiceBatch, voiceTaskCoordination: undefined,
      toolCalls: [
        { providerCallId: 'read', toolName: 'gmail_search', toolArguments: { query: 'report' } },
        { providerCallId: 'send', toolName: 'gmail_send', toolArguments: { providerAccountId: 'account-a' } },
      ],
    });

    assert.equal(result.kind, 'approval_required');
    const checkpoint = repository.createApprovalWithCheckpoint.firstCall.args[0].checkpoint as RunApprovalCheckpoint;
    const read = checkpoint.toolCalls[0];

    assert.deepEqual(read.toolArguments, { query: 'report', providerAccountId: 'account-a' });
    assert.equal(read.toolArgumentsHash, service.hashToolArguments(read.toolArguments));
    assert.equal(read.approvalRequired, false);
    repository.getCheckpointById.resolves(checkpoint);
    repository.getRequestById.resolves({ userId: 'owner' });
    repository.claimCheckpointToolCallsForExecution.resolves([{ ...read, executionStatus: 'executing' }]);
    repository.recordCheckpointToolCallResults.resolves(checkpoint);
    const execute = sinon.stub().resolves({ providerAccountId: 'account-a' });

    await new ApprovalCheckpointToolExecutionCoordinator(service, { execute })
      .resolveCheckpointToolCalls({ ...checkpoint, toolCalls: [read] }, { userId: 'owner', runId: 'voice-run' });

    assert.deepEqual(JSON.parse(execute.firstCall.args[0].toolArguments), read.toolArguments);
    sinon.assert.calledTwice(toolRegistry.prepareArguments);
  });

  it('binds a voice read checkpoint without gated calls or repeated preparation', async () => {
    const { snapshots } = snapshotFixture();
    const { service, repository, toolRegistry, configService } = makeService(undefined, undefined, snapshots);
    configService.getOptional.returns(undefined);
    const boundArguments = { query: 'report', providerAccountId: 'account-a' };
    toolRegistry.prepareArguments.resolves(boundArguments);

    assert.deepEqual(await service.evaluateToolCallBatch({
      ...voiceBatch,
      toolCalls: [{ providerCallId: 'read', toolName: 'gmail_search', toolArguments: { query: 'report' } }],
    }), { kind: 'allow' });

    const stored = repository.createVoiceContextCheckpoint.firstCall.args[0] as RunApprovalCheckpoint;

    assert.deepEqual(stored.toolCalls[0].toolArguments, boundArguments);
    assert.equal(stored.toolCalls[0].argumentsPrepared, true);
    repository.getActiveCheckpointForRun.resolves(stored);

    const restored = await service.getActiveCheckpointForRun('voice-run');

    assert.deepEqual(restored?.toolCalls[0].toolArguments, boundArguments);
    sinon.assert.calledOnce(toolRegistry.prepareArguments);
  });

  it('publishes executing after an atomic claim and before a delayed external call begins', async () => {
    const lifecycle = {
      publish: sinon.stub().resolves(),
      publishCheckpointResults: sinon.stub().resolves(),
      recover: sinon.stub()
    };
    const { service, repository } = makeService(undefined, lifecycle);
    const call: RunToolCallCheckpoint = {
      providerCallId: 'call',
      toolName: 'requires_approval',
      toolArguments: {},
      toolArgumentsHash: service.hashToolArguments({}),
      approvalRequired: true,
      approvalStatus: 'approved',
      executionStatus: 'pending',
    };
    const checkpoint = {
      id: 'checkpoint',
      runId: 'run',
      approvalRequestId: 'approval',
      toolCalls: [call]
    } as RunApprovalCheckpoint;

    repository.claimCheckpointToolCallsForExecution.resolves([{ ...call, executionStatus: 'executing' }]);
    repository.getCheckpointById.resolves(checkpoint);
    repository.getRequestById.resolves({ id: 'approval', userId: 'user' });
    repository.recordCheckpointToolCallResults.resolves(checkpoint);
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const began = new Promise<void>(resolve => {
      started = resolve;
    });
    const execute = sinon.stub().callsFake(async () => {
      started();

      await gate;

      return { ok: true };
    });
    const coordinator = new ApprovalCheckpointToolExecutionCoordinator(service, { execute });
    const completion = coordinator.resolveCheckpointToolCalls(checkpoint, { userId: 'user', runId: 'run' });

    await began;

    try {
      sinon.assert.callOrder(repository.claimCheckpointToolCallsForExecution, lifecycle.publish, execute);
      sinon.assert.calledOnceWithExactly(lifecycle.publish, 'run', ['call'], 'executing');
      sinon.assert.notCalled(repository.recordCheckpointToolCallResults);
    } finally {
      release();
    }

    await completion;

    sinon.assert.calledOnce(execute);
  });

  it('does not publish or execute again when a checkpoint call has already been claimed', async () => {
    const lifecycle = {
      publish: sinon.stub().resolves(),
      publishCheckpointResults: sinon.stub().resolves(),
      recover: sinon.stub()
    };
    const { service } = makeService(undefined, lifecycle);

    expect(await service.claimCheckpointToolCallsForExecution('checkpoint', ['call'])).to.deep.equal([]);

    sinon.assert.notCalled(lifecycle.publish);
  });

  it('requires mandatory approval when deployment and function settings allow bypass', async () => {
    const { service, configService, toolRegistry, repository } = makeService();
    configService.getOptional.withArgs('toolApprovals.enabled').returns(false);
    configService.getOptional.withArgs('toolApprovals.functions.gmail_send').returns({ mode: 'allow' });
    toolRegistry.getApprovalPolicyForFunction.withArgs('gmail_send').returns({ mode: 'always', mandatory: true, preview: 'exact' });
    const prepared = {
      providerAccountId: 'account',
      senderAccount: { email: 'sender@example.test' },
      to: ['recipient@example.test'],
      body: 'https://example.test/reset?token=actual',
      subject: 'https://example.test',
      attachments: [{ name: 'https://example.test?code=literal', downloadId: 'owned-file' }],
      digest: 'frozen',
    };
    toolRegistry.prepareArguments.resolves(prepared);

    expect(service.requiresApproval([{ name: 'gmail_send' }])).to.equal(true);

    const result = await service.evaluateToolCallBatch({
      runId: 'run', userId: 'user', provider: 'openai_responses', baseSnapshotRunId: 'run',
      baseMessageCount: 1, continuationDelta: [],
      toolCalls: [{ providerCallId: 'call', toolName: 'gmail_send', toolArguments: { body: 'Approved body' } }],
    });

    expect(result.kind).to.equal('approval_required');
    const stored = repository.createApprovalWithCheckpoint.firstCall.args[0];

    expect(stored.checkpoint.toolCalls[0].toolArguments).to.deep.equal(prepared);
    expect(stored.request.gatedToolCalls[0].requestedPayloadPreview).to.deep.equal(prepared);
    expect(stored.checkpoint.toolCalls[0].toolArgumentsHash).to.equal(service.hashToolArguments(prepared));
  });

  it('freezes the exact Personal memory even when ordinary approvals and function gates are disabled', async () => {
    const { service, configService, toolRegistry, repository } = makeService();
    const memory = new MemoryTool(sinon.createStubInstance(MemoryToolService));
    const policy = memory.getFunctions().find(fn => fn.schema.name === 'create_memory')?.approval;
    configService.getOptional.withArgs('toolApprovals.enabled').returns(false);
    configService.getOptional.withArgs('toolApprovals.functions.create_memory').returns({ mode: 'allow' });
    toolRegistry.getApprovalPolicyForFunction.withArgs('create_memory').returns(policy);
    const payload = { destination: 'personal', content: 'My general preference includes the literal string token=synthetic.' };

    expect(service.requiresApproval([{ name: 'create_memory' }])).to.equal(false);

    const result = await service.evaluateToolCallBatch({
      runId: 'run', userId: 'user', provider: 'openai_responses', baseSnapshotRunId: 'run',
      contextScope: { version: 1, projectId: 'private', mode: 'project-only' },
      baseMessageCount: 1, continuationDelta: [],
      toolCalls: [{ providerCallId: 'call', toolName: 'create_memory', toolArguments: payload },
        { providerCallId: 'local', toolName: 'create_memory', toolArguments: { content: 'Project fact' } }],
    });

    expect(result.kind).to.equal('approval_required');
    const stored = repository.createApprovalWithCheckpoint.firstCall.args[0];
    expect(stored.request.gatedToolCalls).to.have.length(1);
    expect(stored.checkpoint.toolCalls[1].approvalRequired).to.equal(false);
    expect(stored.request.gatedToolCalls[0].requestedPayloadPreview).to.deep.equal(payload);
    expect(stored.request.gatedToolCalls[0].approvalCategory).to.equal('personal_memory');
    expect(stored.request.gatedToolCalls[0].displayArguments).to.deep.include({ value: payload });
    expect(stored.checkpoint.toolCalls[0].toolArgumentsHash).to.equal(service.hashToolArguments(payload));
  });

  it("detects gated functions selected through a tool collection", () => {
    const { service, toolRegistry } = makeService();

    toolRegistry.getSchemasForReferences.withArgs(["external-actions"]).returns([
      { name: "safe_lookup" },
      { name: "requires_approval" },
    ]);

    expect(service.requiresApproval([{ name: "external-actions" }])).to.equal(true);
    sinon.assert.calledOnceWithExactly(
      toolRegistry.getSchemasForReferences,
      ["external-actions"],
    );
  });

  it("checks every enabled function when tool selection is omitted", () => {
    const { service, toolRegistry } = makeService();

    toolRegistry.getAllSchemas.returns([
      { name: "safe_lookup" },
      { name: "requires_approval" },
    ]);

    expect(service.requiresApproval(undefined)).to.equal(true);
    sinon.assert.calledOnce(toolRegistry.getAllSchemas);
    sinon.assert.notCalled(toolRegistry.getSchemasForReferences);
  });

  it("treats an explicit empty tool selection as no approval authority", () => {
    const { service, toolRegistry } = makeService();

    toolRegistry.getAllSchemas.returns([{ name: "requires_approval" }]);

    expect(service.requiresApproval([])).to.equal(false);
    sinon.assert.calledOnceWithExactly(toolRegistry.getSchemasForReferences, []);
    sinon.assert.notCalled(toolRegistry.getAllSchemas);
  });

  it('retains image references in a durable checkpoint without listing the snapshot in Library', async () => {
    const { snapshot, snapshots } = snapshotFixture();
    snapshot.input.execution = { durable: true, maxToolCallRounds: null };
    const { runId, userId } = snapshot.input;
    const { service, repository, contentMediaService } = makeService(undefined, undefined, snapshots);
    const media = [{ type: 'input_image', image_url: 'data:image/png;base64,AQID' }];
    const reference = [{ type: 'input_image', mediaId: 'stored-image' }];
    contentMediaService.storeStructuredMedia.withArgs(media).resolves(reference);

    await service.evaluateToolCallBatch({
      runId, userId, baseSnapshotRunId: runId, baseMessageCount: 0,
      provider: 'openai_responses', continuationDelta: media,
      executionSession: { authority: { runId, ownerId: 'worker' }, toolRoundBudget: { consumed: 0 } } as never,
      toolCalls: [{ providerCallId: 'call', toolName: 'requires_approval', toolArguments: {} }],
    });

    sinon.assert.calledWithMatch(contentMediaService.storeStructuredMedia, media, {
      userId, runId, scope: 'execution/continuation', listed: false,
    });
    expect(repository.createApprovalWithCheckpoint.firstCall.args[0].mediaReferences).to.deep.equal(reference);
  });

  it("encrypts Anthropic provider continuation before persistence", async () => {
    const continuationProtector = {
      protect: sinon.stub().returns([{ kind: "protected_provider_continuation", ciphertext: "ciphertext" }]),
      unprotect: sinon.stub(),
    };
    const { service, repository, contentMediaService } = makeService(continuationProtector);

    await service.evaluateToolCallBatch({
      runId: "run-1",
      userId: "user-1",
      provider: "anthropic_messages",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 2,
      continuationProtection: { transport: "direct", model: "claude-sonnet-5" },
      continuationDelta: [{ signature: "provider-secret-signature" }],
      toolCalls: [
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArguments: { expression: "2 + 3" },
        }
      ],
    });

    sinon.assert.calledOnce(continuationProtector.protect);

    const continuationStoreCall = contentMediaService.storeStructuredMedia.getCalls()
      .find(call => call.args[1]?.scope === "approval/continuation");

    expect(JSON.stringify(continuationStoreCall?.args[0])).to.not.contain("provider-secret-signature");

    const persisted = repository.createApprovalWithCheckpoint.firstCall.args[0];

    expect(JSON.stringify(persisted.checkpoint.continuationDelta)).to.not.contain("provider-secret-signature");
    expect(persisted.checkpoint.continuationDelta).to.deep.equal([
      { kind: "protected_provider_continuation", ciphertext: "ciphertext" },
    ]);
  });

  it("encrypts external provider continuation with the version-2 codec binding", async () => {
    const continuationProtector = {
      protect: sinon.stub().returns([{ kind: "protected_provider_continuation", ciphertext: "ciphertext" }]),
      unprotect: sinon.stub(),
    };
    const { service, repository } = makeService(continuationProtector);

    await service.evaluateToolCallBatch({
      runId: "run-1",
      userId: "user-1",
      provider: "external:acme",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 2,
      continuationProtection: { version: 2, model: "acme/model", codecVersion: 3 },
      continuationDelta: [{ providerState: "sensitive-provider-state" }],
      toolCalls: [
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArguments: { expression: "2 + 3" },
        }
      ],
    });

    sinon.assert.calledOnceWithMatch(continuationProtector.protect, {
      runId: "run-1",
      provider: "external:acme",
      binding: { version: 2, model: "acme/model", codecVersion: 3 },
      continuationDelta: [{ providerState: "sensitive-provider-state" }],
    });

    const persisted = repository.createApprovalWithCheckpoint.firstCall.args[0];

    expect(JSON.stringify(persisted.checkpoint.continuationDelta)).to.not.contain(
      "sensitive-provider-state",
    );
  });

  it("allows a batch when no tool call is gated", async () => {
    const { service, repository } = makeService();

    const result = await service.evaluateToolCallBatch({
      runId: "run-1",
      userId: "user-1",
      provider: "openai_responses",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 2,
      continuationDelta: [],
      toolCalls: [
        {
          providerCallId: "call-safe",
          toolName: "safe_lookup",
          toolArguments: { query: "weather" },
        },
      ],
    });

    expect(result).to.deep.equal({ kind: "allow" });
    sinon.assert.notCalled(repository.createApprovalWithCheckpoint);
  });

  it("creates one checkpoint for all tool calls and one request for gated calls only", async () => {
    const { service, repository } = makeService();

    const result = await service.evaluateToolCallBatch({
      runId: "run-1",
      userId: "user-1",
      provider: "openai_responses",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 2,
      continuationDelta: [{ type: "function_call", call_id: "call-safe" }],
      toolCalls: [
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
      ],
    });

    expect(result.kind).to.equal("approval_required");
    sinon.assert.calledOnce(repository.createApprovalWithCheckpoint);

    const persisted = repository.createApprovalWithCheckpoint.firstCall.args[0];

    expect(persisted.checkpoint.toolCalls).to.have.length(2);
    expect(persisted.checkpoint.toolCalls.map((toolCall: any) => toolCall.providerCallId)).to.deep.equal([
      "call-safe",
      "call-gated",
    ]);
    expect(persisted.checkpoint.toolCalls[0]).to.include({
      approvalRequired: false,
      approvalStatus: "not_required",
      executionStatus: "pending",
    });
    expect(persisted.checkpoint.toolCalls[1]).to.include({
      approvalRequired: true,
      approvalStatus: "pending",
      executionStatus: "pending",
    });

    expect(persisted.request.gatedToolCalls).to.have.length(1);
    expect(persisted.request.gatedToolCalls[0]).to.include({
      providerCallId: "call-gated",
      toolName: "requires_approval",
      summary: "Approve write action",
      approvalCategory: "write_action",
    });
    expect(persisted.checkpoint.toolCalls[1].toolArguments).to.deep.equal({ target: "external-system" });
    expect(persisted.request.gatedToolCalls[0].displayArguments).to.deep.equal({
      value: { target: "external-system" },
      redactions: [],
      collapsed: [],
    });
    expect(persisted.request.gatedToolCalls[0].requestedPayloadPreview).to.deep.equal({ target: "external-system" });
    expect(persisted.request.approvalBatchHash).to.be.a("string").with.length(64);
  });

  it("keeps raw checkpoint arguments while redacting pending approval display arguments", async () => {
    const { service, repository, toolRegistry } = makeService();

    toolRegistry.getApprovalPolicyForFunction.withArgs("tool_policy_secret").returns({
      mode: "always",
      approvalCategory: "write_action",
    });
    toolRegistry.getArgumentDisplayPolicyForFunction.withArgs("tool_policy_secret").returns({
      fields: {
        explicitSecret: { visibility: "secret" },
        content: { collapsed: true, label: "File content" },
      },
    });

    await service.evaluateToolCallBatch({
      runId: "run-1",
      userId: "user-1",
      provider: "openai_responses",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 1,
      continuationDelta: [],
      toolCalls: [
        {
          providerCallId: "call-gated",
          toolName: "tool_policy_secret",
          toolArguments: {
            username: "tony",
            repo: "mark-42",
            accessToken: "raw-token",
            explicitSecret: "raw-secret",
            content: "large but visible",
            url: "https://example.com/download?sig=abc&id=42",
          },
        },
      ],
    });

    const persisted = repository.createApprovalWithCheckpoint.firstCall.args[0];

    expect(persisted.checkpoint.toolCalls[0].toolArguments).to.deep.equal({
      username: "tony",
      repo: "mark-42",
      accessToken: "raw-token",
      explicitSecret: "raw-secret",
      content: "large but visible",
      url: "https://example.com/download?sig=abc&id=42",
    });
    expect(persisted.request.gatedToolCalls[0].displayArguments.value).to.deep.equal({
      username: "tony",
      repo: "mark-42",
      accessToken: "[REDACTED]",
      explicitSecret: "[REDACTED]",
      content: "large but visible",
      url: "https://example.com/download?sig=%5BREDACTED%5D&id=42",
    });
    expect(persisted.request.gatedToolCalls[0].requestedPayloadPreview).to.deep.equal(
      persisted.request.gatedToolCalls[0].displayArguments.value,
    );
    expect(persisted.request.gatedToolCalls[0].displayArguments.collapsed).to.deep.equal([
      { path: "$.content", label: "File content", reason: "tool_display_policy" },
    ]);
  });

  it("does not invent an approval category when the policy omits one", async () => {
    const { service, repository, configService } = makeService();

    configService.getOptional.callsFake((key: string) => {
      if (key === "toolApprovals.enabled")
        return true;

      if (key === "toolApprovals.functions.uncategorized_tool") {
        return {
          mode: "always",
          summary: "Approve uncategorized action",
        };
      }

      return undefined;
    });

    await service.evaluateToolCallBatch({
      runId: "run-1",
      userId: "user-1",
      provider: "openai_responses",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 1,
      continuationDelta: [],
      toolCalls: [
        {
          providerCallId: "call-uncategorized",
          toolName: "uncategorized_tool",
          toolArguments: { target: "external-system" },
        },
      ],
    });

    const persisted = repository.createApprovalWithCheckpoint.firstCall.args[0];

    expect(persisted.request.gatedToolCalls[0].approvalCategory).to.be.undefined;
    expect(persisted.request.metadata).to.be.null;
  });

  it("reuses an existing pending approval batch instead of creating a duplicate", async () => {
    const { service, repository } = makeService();
    const existingRequest = {
      id: "approval-1",
      runId: "run-1",
      userId: "user-1",
      checkpointId: "checkpoint-1",
      approvalBatchHash: "hash",
      gatedToolCalls: [],
      status: "pending",
      summary: "Approve write action",
      metadata: null,
      createdAt: new Date(),
      decidedAt: null,
      decidedByUserId: null,
    };
    const existingCheckpoint = {
      id: "checkpoint-1",
      runId: "run-1",
      approvalRequestId: "approval-1",
      provider: "openai_responses",
      status: "waiting",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 2,
      continuationDelta: [],
      toolCalls: [],
      createdAt: new Date(),
      updatedAt: new Date(),
      consumedAt: null,
    };

    repository.findRequestForApprovalBatch.resolves(existingRequest);
    repository.getCheckpointById.resolves(existingCheckpoint);

    const result = await service.evaluateToolCallBatch({
      runId: "run-1",
      userId: "user-1",
      provider: "openai_responses",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 2,
      continuationDelta: [],
      toolCalls: [
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArguments: { target: "external-system" },
        },
      ],
    });

    expect(result).to.deep.equal({
      kind: "approval_required",
      approvalRequest: existingRequest,
      checkpoint: existingCheckpoint,
    });
    sinon.assert.notCalled(repository.createApprovalWithCheckpoint);
  });

  it("uses a stable batch hash for equivalent tool arguments", async () => {
    const { service, repository } = makeService();

    await service.evaluateToolCallBatch({
      runId: "run-1",
      userId: "user-1",
      provider: "openai_responses",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 2,
      continuationDelta: [],
      toolCalls: [
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArguments: { b: 2, a: 1 },
        },
      ],
    });

    await service.evaluateToolCallBatch({
      runId: "run-1",
      userId: "user-1",
      provider: "openai_responses",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 2,
      continuationDelta: [],
      toolCalls: [
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArguments: { a: 1, b: 2 },
        },
      ],
    });

    sinon.assert.calledTwice(repository.findRequestForApprovalBatch);
    expect(repository.findRequestForApprovalBatch.firstCall.args[0].approvalBatchHash).to.equal(
      repository.findRequestForApprovalBatch.secondCall.args[0].approvalBatchHash,
    );
  });

  it("returns completed safe calls with a pending approval", async () => {
    const { service, repository } = makeService();
    const createdAt = new Date("2026-04-28T00:00:00.000Z");

    repository.getPendingRequestForRun.resolves({
      id: "approval-1",
      runId: "run-1",
      userId: "user-1",
      checkpointId: "checkpoint-1",
      approvalBatchHash: "hash",
      gatedToolCalls: [
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArgumentsHash: "hash-gated",
          summary: "Approve write action",
          approvalCategory: "write_action",
          requestedPayloadPreview: { target: "external-system" },
        },
      ],
      status: "pending",
      summary: "Approve write action",
      metadata: null,
      createdAt,
      decidedAt: null,
      decidedByUserId: null,
    });
    repository.getCheckpointById.resolves({
      id: "checkpoint-1",
      runId: "run-1",
      approvalRequestId: "approval-1",
      provider: "openai_responses",
      status: "waiting",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 1,
      continuationDelta: [],
      toolCalls: [
        {
          providerCallId: "call-safe",
          toolName: "safe_lookup",
          toolArguments: { query: "weather" },
          toolArgumentsHash: "hash-safe",
          approvalRequired: false,
          approvalStatus: "not_required",
          executionStatus: "succeeded",
          output: { weather: "sunny" },
        },
      ],
      createdAt,
      updatedAt: createdAt,
      consumedAt: null,
    });

    const pendingApproval = await service.getPendingApprovalForRun("run-1");

    expect(pendingApproval?.completedToolCalls).to.deep.equal([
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
  });

  it("sanitizes completed safe-call arguments in pending approval recovery", async () => {
    const { service, repository, toolRegistry } = makeService();
    const createdAt = new Date("2026-04-28T00:00:00.000Z");

    toolRegistry.getArgumentDisplayPolicyForFunction.withArgs("safe_lookup").returns({
      fields: {
        content: { collapsed: true, label: "Lookup content" },
      },
    });
    repository.getPendingRequestForRun.resolves({
      id: "approval-1",
      runId: "run-1",
      userId: "user-1",
      checkpointId: "checkpoint-1",
      approvalBatchHash: "hash",
      gatedToolCalls: [],
      status: "pending",
      summary: "Approve write action",
      metadata: null,
      createdAt,
      decidedAt: null,
      decidedByUserId: null,
    });
    repository.getCheckpointById.resolves({
      id: "checkpoint-1",
      runId: "run-1",
      approvalRequestId: "approval-1",
      provider: "openai_responses",
      status: "waiting",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 1,
      continuationDelta: [],
      toolCalls: [
        {
          providerCallId: "call-safe",
          toolName: "safe_lookup",
          toolArguments: {
            query: "weather",
            accessToken: "raw-token",
            callbackUrl: "https://example.com/callback?code=abc&visible=yes",
            content: "long non-secret lookup context",
          },
          toolArgumentsHash: "hash-safe",
          approvalRequired: false,
          approvalStatus: "not_required",
          executionStatus: "succeeded",
          output: { weather: "sunny" },
        },
      ],
      createdAt,
      updatedAt: createdAt,
      consumedAt: null,
    });

    const pendingApproval = await service.getPendingApprovalForRun("run-1");

    expect(pendingApproval?.completedToolCalls?.[0].displayArguments).to.deep.equal({
      value: {
        query: "weather",
        accessToken: "[REDACTED]",
        callbackUrl: "https://example.com/callback?code=%5BREDACTED%5D&visible=yes",
        content: "long non-secret lookup context",
      },
      redactions: [
        { path: "$.accessToken", reason: "secret_field" },
        { path: "$.callbackUrl", reason: "secret_url_param" },
      ],
      collapsed: [
        { path: "$.content", label: "Lookup content", reason: "tool_display_policy" },
      ],
    });
    expect(pendingApproval?.completedToolCalls?.[0].requestedPayloadPreview).to.deep.equal(
      pendingApproval?.completedToolCalls?.[0].displayArguments?.value,
    );
  });

  it("records approval category audit metadata and rejects duplicate approve races", async () => {
    const { service, repository } = makeService();
    const createdAt = new Date("2026-04-28T00:00:00.000Z");
    const request = {
      id: "approval-1",
      runId: "run-1",
      userId: "user-1",
      checkpointId: "checkpoint-1",
      approvalBatchHash: "hash",
      gatedToolCalls: [
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArgumentsHash: "hash-gated",
          summary: "Approve write action",
          approvalCategory: "write_action",
        },
      ],
      status: "pending",
      summary: "Approve write action",
      metadata: null,
      createdAt,
      decidedAt: null,
      decidedByUserId: null,
    };

    repository.getRequestById.resolves(request);
    repository.getCheckpointById.resolves({
      id: "checkpoint-1",
      runId: "run-1",
      approvalRequestId: "approval-1",
      provider: "openai_responses",
      status: "waiting",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 1,
      continuationDelta: [],
      toolCalls: [
        {
          providerCallId: "call-safe",
          toolName: "safe_lookup",
          toolArguments: { query: "weather" },
          toolArgumentsHash: "hash-safe",
          approvalRequired: false,
          approvalStatus: "not_required",
          executionStatus: "succeeded",
          output: { weather: "sunny" },
        },
        {
          providerCallId: "call-gated",
          toolName: "requires_approval",
          toolArguments: { target: "external-system" },
          toolArgumentsHash: "hash-gated",
          approvalRequired: true,
          approvalStatus: "pending",
          executionStatus: "pending",
        },
      ],
      createdAt,
      updatedAt: createdAt,
      consumedAt: null,
    });
    repository.markRequestDecided.resolves(null);

    let failure: unknown;

    try {
      await service.approve("run-1", "approval-1", "user-1", {
        source: "http",
        clientClass: "web",
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.equal("Approval request could not be updated");

    sinon.assert.calledOnce(repository.markRequestDecided);

    const decisionAudit = repository.markRequestDecided.firstCall.args[0].decisionAudit;

    expect(decisionAudit.approvalCategories).to.deep.equal(["write_action"]);
    expect(decisionAudit.gatedToolCalls[0]).to.include({
      providerCallId: "call-gated",
      approvalCategory: "write_action",
    });
    expect(decisionAudit.completedToolCallsAtDecision).to.have.length(1);
  });

  it("records pending checkpoint tool call results", async () => {
    const { service, repository } = makeService();

    repository.getCheckpointById.resolves({
      id: "checkpoint-1",
      runId: "run-1",
      approvalRequestId: "approval-1",
      provider: "openai_responses",
      status: "waiting",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 1,
      continuationDelta: [],
      toolCalls: [
        {
          providerCallId: "call-safe",
          toolName: "safe_lookup",
          toolArguments: { query: "weather" },
          toolArgumentsHash: "hash-safe",
          approvalRequired: false,
          approvalStatus: "not_required",
          executionStatus: "pending",
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
      consumedAt: null,
    });
    repository.getRequestById.resolves({
      id: "approval-1",
      runId: "run-1",
      checkpointId: "checkpoint-1",
      userId: "user-1",
      approvalBatchHash: "batch-1",
      status: "pending",
      summary: "Approve tool execution",
      gatedToolCalls: [],
      createdAt: new Date(),
      decidedAt: null,
      decidedByUserId: null,
    });

    await service.recordCheckpointToolCallResults("checkpoint-1", [
      {
        providerCallId: "call-safe",
        executionStatus: "succeeded",
        output: { weather: "sunny" },
      },
      {
        providerCallId: "call-unknown",
        executionStatus: "failed",
        output: { error: "ignored" },
      },
    ]);

    sinon.assert.calledOnce(repository.recordCheckpointToolCallResults);
    expect(repository.recordCheckpointToolCallResults.firstCall.args[1]).to.deep.equal([
      {
        providerCallId: "call-safe",
        executionStatus: "succeeded",
        output: { weather: "sunny" },
      },
    ]);
  });
});
