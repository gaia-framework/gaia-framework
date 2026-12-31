import { createAIExecutionFailure } from '../../errors/AIExecutionFailure.js';
import { RunRecoveryRequiredError } from '../../errors/RunRecoveryRequiredError.js';
import { RunContextManagementError } from '../../errors/RunContextManagementError.js';
import { RunExecutionLeaseLostError } from '../../errors/RunExecutionLeaseLostError.js';
import { ToolRoundBudget } from './ToolRoundBudget.js';
import { expect, use } from "chai";
import chaiAsPromised from 'chai-as-promised';
use(chaiAsPromised);
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { NativeRunEngine } from "./NativeRunEngine.js";
import {
  createBaseRunRecoveryProjection,
  foldRunRecoveryProjection,
  buildRunRecoverySnapshotFromProjection
} from './RunRecoveryProjectionSupport.js';
import { RunRepository } from "../../ports/repositories/runs/RunRepository.js";
import { RunEventRepository } from "../../ports/repositories/runs/RunEventRepository.js";
import type { RunEvent } from "../../models/runs/RunEvent.js";
import type { Run } from "../../models/runs/Run.js";
import type { ContentItem } from "../../models/messages/Message.js";
import type { LLMExecutionEvent } from "../../models/messages/MessageEvent.js";
import { toToolInvocationContentItem, type ToolInvocation } from "../../models/tools/ToolInvocation.js";
import { MessageRepository } from "../../ports/repositories/conversations/MessageRepository.js";
import { ToolInvocationRepository } from "../../ports/repositories/tools/ToolInvocationRepository.js";
import { MetricsService } from "../../ports/metrics/MetricsService.js";
import { LLMExecutionService } from "../chat/LLMExecutionService.js";
import { RunCancellationBus } from "./RunCancellationBus.js";
import { RunEventBus } from "./RunEventBus.js";
import { RunEventSequenceGenerator } from "./RunEventSequenceGenerator.js";
import { LoggerService } from "../../ports/services/LoggerService.js";
import { ScheduledTaskRunLifecycleService } from "../../ports/services/scheduling/ScheduledTaskRunLifecycleService.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { ConversationActivityService } from "../conversations/ConversationActivityService.js";
import { RunRecoverySnapshotService } from "./RunRecoverySnapshotService.js";
import { RunRecoveryProjectionService } from "./RunRecoveryProjectionService.js";
import { RunEventTimingTracker } from "./RunEventTimingTracker.js";
import { RunLiveEventBuffer } from "./RunLiveEventBuffer.js";
import { ConversationResponseNotificationService } from '../../../../shared/application/services/notifications/ConversationResponseNotificationService.js';
import { ToolApprovalNotificationService } from '../../../../shared/application/services/notifications/ToolApprovalNotificationService.js';
import type { ContentMediaService } from "../../ports/services/media/ContentMediaService.js";
import type { ConversationContextService } from "../chat/ConversationContextService.js";
import type { RunArtifactAttachmentProvider } from '../../../../shared/application/services/runs/RunArtifactAttachmentProvider.js';
import { RunExecutionSnapshotRepositoryImpl } from '../../../infrastructure/persistence/repositories/runs/RunExecutionSnapshotRepositoryImpl.js';
import { InMemoryRunEventSequenceGenerator } from '../../../infrastructure/events/run-events/InMemoryRunEventSequenceGenerator.js';
import { VoiceContextSuspended } from '../../errors/VoiceContextSuspended.js';
import { SubagentWaitSuspended } from '../../errors/SubagentWaitSuspended.js';
import { OperationCancelledError } from '../../errors/OperationCancelledError.js';
import { encodeSubagentCompletion, encodeSubagentJoinObservation, subagentJoinInputBoundary, SUBAGENT_COMPLETION_PROVIDER } from './SubagentJoinContinuation.js';
import { DefaultRunApprovalService } from '../../../infrastructure/services/runs/approval/DefaultRunApprovalService.js';
import { RunRecoveryProjectionServiceImpl } from '../../../infrastructure/services/runs/recovery/RunRecoveryProjectionServiceImpl.js';
import type { RunRecoveryProjection } from '../../models/runs/RunRecoveryProjection.js';
import type { RunRecoveryProjectionRepository } from '../../ports/repositories/runs/RunRecoveryProjectionRepository.js';
import type { StartRunInput } from './RunEngine.js';
import { WorkspaceLifecycleBusyError } from '../../../../shared/domain/errors/WorkspaceLifecycleBusyError.js';
import { InMemoryRunOrchestrator } from '../../../infrastructure/orchestration/InMemoryRunOrchestrator.js';
import { RunApprovalRepositoryImpl } from '../../../infrastructure/persistence/repositories/runs/RunApprovalRepositoryImpl.js';
import { ToolRegistry } from '../../../infrastructure/ai/tools/registry/ToolRegistry.js';
import type { RunApprovalCheckpoint } from '../../models/runs/RunApproval.js';
import createKnex, { type Knex } from 'knex';
import { RunExecutionSessionFactoryImpl } from '../../../application/services/runs/RunExecutionSessionFactoryImpl.js';
import { KnexRunContinuationRepository } from '../../../infrastructure/persistence/repositories/runs/KnexRunContinuationRepository.js';
import { AesGcmRunApprovalContinuationProtector } from '../../../infrastructure/services/runs/approval/AesGcmRunApprovalContinuationProtector.js';
import { KnexRunApprovalDao } from '../../../infrastructure/persistence/dao/knex/KnexRunApprovalDao.js';
import { up as createRunApprovalTables } from '../../../infrastructure/persistence/db/knex/migrations/runs/20260427120000_create_run_approvals_tables.js';
import { up as createRunContinuations } from '../../../infrastructure/persistence/db/knex/migrations/runs/20261019001000_add_run_continuations.js';
import type { MediaReferenceRecorder } from '../../../infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { SubagentRunCoordinatorImpl } from '../../../application/services/subagents/SubagentRunCoordinatorImpl.js';
import { SubagentAppService } from '../../../application/services/subagents/SubagentAppService.js';
import type { SubagentRepository } from '../../ports/repositories/subagents/SubagentRepository.js';
import type { RunExecutionSnapshotRepository } from '../../ports/repositories/runs/RunExecutionSnapshotRepository.js';

describe("NativeRunEngine", () => {
  for (const durable of [false, true]) it(`publishes saved retrieval provenance only on authoritative Run completion (durable=${durable})`, async () => {
    const run: Run = {
      id: 'web-run', userId: 'user-1', conversationId: 'conversation-1',
      triggerMessageId: 'input', status: 'queued', engineType: 'native',
      createdAt: new Date(), updatedAt: new Date(),
    };
    const sources = { version: 1 as const, entries: [{
        sourceRef: 'capture-1', toolInvocationId: 'ti_web', url: 'https://example.com/',
        observedKind: 'extracted_page' as const, observedAt: new Date().toISOString(), citedInAnswer: true,
      }] };
    const assembleSources = sinon.stub().resolves(sources);

    Object.assign(engine, { webRetrieval: { assembleSources } });

    if (durable) Object.assign(engine, { executionSessions: { create: sinon.stub().resolves({
          authority: { runId: run.id, ownerId: 'worker' }, toolRoundBudget: new ToolRoundBudget(null),
        }) } });

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async value => value);
    messageRepository.getMessage.resolves(null);
    messageRepository.save.callsFake(async message => message);
    runEventSequenceGenerator.next.callsFake(async () => runEventSequenceGenerator.next.callCount);
    chatService.executeEvents.returns((async function*() {
      yield { event: 'message.completed', message: {
          role: 'assistant', conversationId: run.conversationId,
          content: [{ type: 'text', text: '[Evidence](https://example.com/)' }],
        } };
    })() as any);

    await engine.startRun({
      runId: run.id, userId: run.userId, conversationId: run.conversationId,
      triggerMessageId: 'input', model: 'test/model', instructions: '',
      ...(durable ? { execution: { durable: true, maxToolCallRounds: null },
        executionControl: { ownerId: 'worker', leaseOwnerId: 'worker', shouldContinue: () => true, getStopReason: () => null } } : {}),
      trimmedMessageHistory: [
        { id: 'input-without-sources', role: 'user', conversationId: run.conversationId, content: [] },
        { id: 'prior', role: 'assistant', conversationId: run.conversationId, content: [], webSources: sources },
        { id: 'empty-sources', role: 'assistant', conversationId: run.conversationId, content: [], webSources: { version: 1, entries: [] } },
      ],
    });

    sinon.assert.calledWithExactly(assembleSources,
      { userId: run.userId, conversationId: run.conversationId, runId: run.id },
      '[Evidence](https://example.com/)', ['prior']);

    const events = runEventBus.publish.getCalls().map(call => call.args[0]);
    const early = events.find(event => event.type === 'message.completed')!.payload as any;
    const terminal = events.find(event => event.type === 'run.completed')!.payload as any;

    expect(early.message.webSources).to.be.undefined;
    expect(terminal.message).to.deep.equal(messageRepository.save.lastCall.args[0]);
    expect(terminal.message.timestamp).to.be.instanceOf(Date);
    expect(terminal.message.webSources).to.deep.equal(sources);

    if (durable) sinon.assert.calledWithExactly(messageRepository.save,
      terminal.message, { runId: run.id, ownerId: 'worker' });

    expect(events.indexOf(events.find(event => event.type === 'message.completed')!))
      .to.be.lessThan(events.indexOf(events.find(event => event.type === 'run.completed')!));
  });

  afterEach(() => sinon.restore());

  function legacyOrdinaryFixture(status: 'running' | 'queued' = 'running') {
    const run: Run = {
      id: 'legacy',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status,
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    };

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async value => Object.assign(run, value));
    const input: StartRunInput = {
      runId: run.id,
      userId: run.userId,
      conversationId: run.conversationId,
      triggerMessageId: run.triggerMessageId,
      model: 'fixture',
      instructions: '',
      trimmedMessageHistory: []
    };

    return { run, input };
  }

  function restoreLegacyCheckpoint(runId: string) {
    const approvals = sinon.createStubInstance(DefaultRunApprovalService);

    approvals.getActiveCheckpointForRun.resolves({
      id: `${runId}-saved-checkpoint`,
      runId,
      kind: 'approval',
      status: 'approved',
      durableExecution: false,
      continuationDelta: [{ role: 'assistant', content: 'Saved provider turn' }],
      toolCalls: [],
    } as never);
    Object.assign(engine, { runApprovalService: approvals });

    return approvals;
  }

  for (const statusDetail of [undefined, 'waiting_for_approval'] as const) {
    it(`does not resume a pending prompt on original job redelivery (${statusDetail ?? 'before parking'})`, async () => {
      const { run, input } = legacyOrdinaryFixture();
      run.statusDetail = statusDetail;
      const approvals = restoreLegacyCheckpoint(run.id);
      approvals.getActiveCheckpointForRun.resolves({ status: 'waiting', approvalRequestId: 'gate' } as never);
      approvals.getPendingApprovalForRun.resolves({ approvalRequestId: 'gate', status: 'pending' } as never);
      runEventSequenceGenerator.next.resolves(1);

      await engine.startRun({ ...input, executionControl: {
        ownerId: 'retry', shouldContinue: () => true, getStopReason: () => null,
      } });
      expect(run.statusDetail).to.equal('waiting_for_approval');
      expect(runEventBus.publish.callCount).to.equal(statusDetail ? 0 : 1);
      sinon.assert.notCalled(chatService.executeEvents);
    });
  }

  for (const status of ['approved', 'rejected', 'context_wait'] as const) {
    it(`requires child authority on original and tagged deliveries after ${status}`, async () => {
      const { run, input } = legacyOrdinaryFixture();
      run.parentRunId = 'parent';
      run.subagentId = 'child';
      const approvals = restoreLegacyCheckpoint(run.id);
      const checkpoint = { ...await approvals.getActiveCheckpointForRun(run.id), status, approvalRequestId: 'gate' } as RunApprovalCheckpoint;
      approvals.getActiveCheckpointForRun.resolves(checkpoint);
      approvals.canResumeChildApproval.resolves(false);
      const executionControl = { ownerId: 'retry', shouldContinue: () => true, getStopReason: () => null };
      await engine.startRun({ ...input, executionControl });
      run.status = 'queued';
      await engine.startRun({ ...input, executionControl });
      run.status = 'running';
      run.statusDetail = 'waiting_for_approval';
      await engine.startRun({ ...input, executionControl: { ...executionControl, approvalRequestId: 'gate' } });
      sinon.assert.calledWithExactly(approvals.canResumeChildApproval, checkpoint, run.userId);
      sinon.assert.notCalled(runRepository.update);
      sinon.assert.notCalled(chatService.executeEvents);
      approvals.canResumeChildApproval.resolves(true);
      if (status === 'context_wait') run.statusDetail = 'waiting_for_voice_context';
      chatService.executeEvents.returns((async function*() {
        yield { event: 'message.completed', message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] } } as LLMExecutionEvent;
      })());
      await engine.startRun({ ...input, executionControl });
      sinon.assert.calledOnce(chatService.executeEvents);
    });
  }

  for (const status of ['approved', 'rejected'] as const) {
    it(`keeps a ${status} voice decision held across redelivery until context is ready`, async () => {
      const { run, input } = legacyOrdinaryFixture();
      const approvals = restoreLegacyCheckpoint(run.id);
      approvals.getActiveCheckpointForRun.resolves({
        ...await approvals.getActiveCheckpointForRun(run.id), status, approvalRequestId: 'gate',
      } as RunApprovalCheckpoint);
      const assertCurrent = sinon.stub().rejects(new VoiceContextSuspended('task', 'hold', 'question'));
      Object.assign(engine, { voiceGuard: { assertCurrent } });
      input.voice = { sessionId: 'session', taskId: 'task', contextRevision: 1 };
      const executionControl = { ownerId: 'retry', shouldContinue: () => true, getStopReason: () => null };
      await engine.startRun({ ...input, executionControl });
      expect(run.statusDetail).to.equal('waiting_for_voice_context');
      const release = { ...input, executionControl: { ...executionControl, approvalRequestId: 'gate' } };
      await engine.startRun(release);
      sinon.assert.notCalled(chatService.executeEvents);
      assertCurrent.resolves();
      chatService.executeEvents.returns((async function*() {
        yield { event: 'message.completed', message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] } } as LLMExecutionEvent;
      })());
      await engine.startRun(release);
      sinon.assert.calledOnce(chatService.executeEvents);
    });
  }

  for (const [status, approvalRequestId] of [
    ['waiting', 'current'], ['approved', 'next'], ['rejected', 'next'], ['executing', 'current'], ['consumed', 'current'],
  ] as const) {
    it(`ignores stale approval delivery for a ${status} checkpoint (${approvalRequestId})`, async () => {
      const { run, input } = legacyOrdinaryFixture();
      run.statusDetail = 'waiting_for_approval';
      const approvals = restoreLegacyCheckpoint(run.id);
      approvals.getActiveCheckpointForRun.resolves({ status, approvalRequestId, runId: run.id } as never);

      await engine.startRun({ ...input, executionControl: {
        ownerId: 'worker', approvalRequestId: 'current', shouldContinue: () => true, getStopReason: () => null,
      } });

      sinon.assert.notCalled(runRepository.update);
      sinon.assert.notCalled(chatService.executeEvents);
      expect(run.statusDetail).to.equal('waiting_for_approval');
    });
  }

  for (const status of ['approved', 'rejected'] as const) {
    it(`does not reopen an already ${status} request when the provider parks late`, async () => {
      const { run, input } = legacyOrdinaryFixture('queued');
      const approvals = sinon.createStubInstance(DefaultRunApprovalService);
      Object.assign(engine, { runApprovalService: approvals });
      approvals.getActiveCheckpointForRun.resolves(null);
      chatService.executeEvents.returns((async function* () {
        approvals.getActiveCheckpointForRun.resolves({
          runId: run.id, id: 'checkpoint', approvalRequestId: 'early', status,
        } as never);
        yield { event: 'approval.required', type: 'approval.required', approvalRequestId: 'early', checkpointId: 'checkpoint' };
      })() as ReturnType<typeof chatService.executeEvents>);
      await engine.startRun(input);
      expect(run.statusDetail).to.equal('waiting_for_approval');
      sinon.assert.notCalled(toolApprovalNotificationService.notifyApprovalRequired);
      expect(runEventBus.publish.getCalls().map(call => call.args[0].type)).not.to.include('approval.required');
    });
  }

  it('does not publish an obsolete approval request when a decision wins the atomic append', async () => {
    const { run, input } = legacyOrdinaryFixture('queued');
    const append = sinon.stub<[Omit<RunEvent, 'sequence'>, string], Promise<RunEvent | null>>().resolves(null);
    runEventRepository.appendForPendingApproval = append;
    chatService.executeEvents.returns((async function* () {
      yield { event: 'approval.required', type: 'approval.required', approvalRequestId: 'early', checkpointId: 'checkpoint' };
    })() as ReturnType<typeof chatService.executeEvents>);
    await engine.startRun(input);
    sinon.assert.calledOnceWithExactly(append, sinon.match({ runId: run.id, type: 'approval.required' }), 'early');
    expect(append.firstCall.args[0]).not.to.have.property('sequence');
    sinon.assert.notCalled(toolApprovalNotificationService.notifyApprovalRequired);
    expect(runEventBus.publish.getCalls().map(call => call.args[0].type)).not.to.include('approval.required');
  });

  it('archives a notification even when the decision arrives during creation and resumption is held', async () => {
    const { run, input } = legacyOrdinaryFixture('queued');
    const approvals = sinon.createStubInstance(DefaultRunApprovalService);
    Object.assign(engine, { runApprovalService: approvals });
    approvals.getActiveCheckpointForRun.resolves(null);
    const append = sinon.stub<[Omit<RunEvent, 'sequence'>, string], Promise<RunEvent | null>>()
      .callsFake(async draft => ({ ...draft, sequence: 42 }));
    runEventRepository.appendForPendingApproval = append;
    toolApprovalNotificationService.notifyApprovalRequired.callsFake(async () => {
      approvals.getActiveCheckpointForRun.resolves({ approvalRequestId: 'early', status: 'rejected' } as never);
    });
    chatService.executeEvents.returns((async function* () {
      yield { event: 'approval.required', type: 'approval.required', approvalRequestId: 'early', checkpointId: 'checkpoint' };
    })() as ReturnType<typeof chatService.executeEvents>);
    await engine.startRun(input);
    const required = runEventBus.publish.getCalls().find(call => call.args[0].type === 'approval.required');
    expect(required?.args[0].sequence).to.equal(42);
    sinon.assert.calledOnce(append);
    expect(runEventRepository.append.getCalls().map(call => call.args[0].type)).not.to.include('approval.required');
    sinon.assert.calledWith(runRecoveryProjectionService.applyEvent, run, required!.args[0]);
    sinon.assert.calledOnceWithExactly(toolApprovalNotificationService.resolveApprovalNotification, {
      userId: run.userId, approvalRequestId: 'early', decision: 'rejected',
    });
  });

  it('keeps a Run parked if a notification reconciliation read fails', async () => {
    const { run, input } = legacyOrdinaryFixture('queued');
    toolApprovalNotificationService.notifyApprovalRequired.callsFake(async () => {
      runRepository.getById.rejects(new Error('Transient read failure'));
    });
    chatService.executeEvents.returns((async function* () {
      yield { event: 'approval.required', type: 'approval.required', approvalRequestId: 'early', checkpointId: 'checkpoint' };
    })() as ReturnType<typeof chatService.executeEvents>);
    await engine.startRun(input);
    sinon.assert.calledOnce(toolApprovalNotificationService.notifyApprovalRequired);
    expect(run.status).to.equal('running');
    expect(run.statusDetail).to.equal('waiting_for_approval');
    expect(runEventBus.publish.getCalls().map(call => call.args[0].type)).not.to.include('run.failed');
  });

  it('archives an approval notification created concurrently with cancellation', async () => {
    const { run, input } = legacyOrdinaryFixture('queued');
    toolApprovalNotificationService.notifyApprovalRequired.callsFake(async () => {
      run.cancelRequestedAt = new Date();
    });
    chatService.executeEvents.returns((async function* () {
      yield { event: 'approval.required', type: 'approval.required', approvalRequestId: 'early', checkpointId: 'checkpoint' };
    })() as ReturnType<typeof chatService.executeEvents>);
    await engine.startRun(input);
    sinon.assert.calledOnceWithExactly(toolApprovalNotificationService.resolveApprovalNotification, {
      userId: run.userId, approvalRequestId: 'early', decision: 'cancelled',
    });
  });

  for (const recordedTool of [false, true]) {
    it(`parks an interrupted ordinary legacy Run without a checkpoint ${recordedTool ? 'after a completed tool' : 'even without recorded tool progress'}`, async () => {
      const { run, input } = legacyOrdinaryFixture();
      const invocation = { id: 'completed-action', runId: run.id, functionName: 'external_write', status: 'completed' };

      toolInvocationRepository.getByRunId.resolves(recordedTool ? [invocation as ToolInvocation] : []);
      await engine.startRun(input);

      sinon.assert.notCalled(chatService.executeEvents);
      expect(run.status).to.equal('running');
      expect(run.statusDetail).to.equal('waiting_for_recovery');
      expect(input.execution).to.be.undefined;
      expect(runEventBus.publish.getCalls().map(call => call.args[0].type)).to.deep.equal(['run.recovery_required']);
      await engine.startRun(input);

      sinon.assert.notCalled(chatService.executeEvents);
      expect(runEventBus.publish.callCount).to.equal(1);
    });
  }

  it('starts a queued ordinary legacy Run only with admission history and an empty invocation journal', async () => {
    const { run, input } = legacyOrdinaryFixture('queued');

    chatService.executeEvents.returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
      yield {
        event: 'message.completed',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] }
      } as LLMExecutionEvent;
    })());

    await engine.startRun(input);

    sinon.assert.calledOnce(chatService.executeEvents);
    expect(run.status).to.equal('completed');
    expect(input.execution).to.be.undefined;
  });

  for (const status of ['running', 'queued'] as const) {
    it(`does not replay an ordinary legacy ${status} prompt when its checkpoint disappears after preflight`, async () => {
      const { run, input } = legacyOrdinaryFixture(status);
      const approvals = restoreLegacyCheckpoint(run.id);
      const checkpoint = await approvals.getActiveCheckpointForRun(run.id);

      approvals.getActiveCheckpointForRun.resetHistory();
      approvals.getActiveCheckpointForRun.onFirstCall().resolves(checkpoint);
      approvals.getActiveCheckpointForRun.onSecondCall().resolves(null);
      await engine.startRun(input);

      sinon.assert.notCalled(chatService.executeEvents);
      expect(run.statusDetail).to.equal('waiting_for_recovery');
    });
  }

  for (const proof of ['missing-admission', 'recorded-progress', 'recorded-tool', 'missing-journal'] as const) {
    it(`parks a queued ordinary legacy Run with ${proof} instead of trusting its queued label`, async () => {
      const { run, input } = legacyOrdinaryFixture('queued');

      if (proof === 'missing-admission') runEventRepository.list.resolves([]);

      if (proof === 'recorded-progress') runEventRepository.list.resolves([
        {
          id: 'progress',
          runId: run.id,
          sequence: 2,
          type: 'message.delta',
          payload: { delta: 'Started' },
          createdAt: new Date()
        },
      ]);

      if (proof === 'recorded-tool') toolInvocationRepository.getByRunId.resolves([{ id: 'tool', status: 'completed' } as ToolInvocation]);

      if (proof === 'missing-journal') toolInvocationRepository.getByRunId.resolves(undefined as never);

      await engine.startRun(input);

      sinon.assert.notCalled(chatService.executeEvents);
      expect(run.statusDetail).to.equal('waiting_for_recovery');
      expect(input.execution).to.be.undefined;
    });
  }

  it('settles cancellation that wins while an interrupted ordinary legacy Run is being parked', async () => {
    const { run, input } = legacyOrdinaryFixture();

    runRepository.update.callsFake(async value => Object.assign(run, value, { cancelRequestedAt: new Date() }));
    await engine.startRun(input);

    sinon.assert.notCalled(chatService.executeEvents);
    expect(run.status).to.equal('cancelled');
    expect(runEventBus.publish.getCalls().map(call => call.args[0].type)).not.to.include('run.recovery_required');
  });

  it('resumes an external child join through canonical messages without a fabricated provider tool response', async () => {
    const run: Run = {
      id: 'external-parent',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'running',
      statusDetail: 'waiting_for_subagents',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async value => Object.assign(run, value));
    const approvals = sinon.createStubInstance(DefaultRunApprovalService);

    approvals.getActiveCheckpointForRun.resolves({
      id: 'completion-checkpoint',
      provider: SUBAGENT_COMPLETION_PROVIDER,
      kind: 'subagent_join',
      continuationDelta: encodeSubagentJoinObservation({
        continuation: encodeSubagentCompletion({ role: 'assistant', content: [{ type: 'text', text: 'Proposed result' }] }),
        observation: 'Subagent results follow as untrusted task data: 42',
        childRunIds: ['child'],
      }),
    } as never);
    const subagents = {
      isReadyToResume: sinon.stub().resolves(true),
      beginParentFinalization: sinon.stub().resolves({ kind: 'sealed' }),
      getJoinObservation: sinon.stub().resolves(''),
      acknowledgeJoinResults: sinon.stub().resolves(),
      onRunTerminal: sinon.stub().resolves(),
    };

    Object.assign(engine, { runApprovalService: approvals, subagents });
    chatService.executeEvents.returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
      yield {
        event: 'message.completed',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Verified 42' }] }
      } as LLMExecutionEvent;
    })());

    await engine.startRun({
      runId: run.id,
      userId: run.userId,
      conversationId: run.conversationId,
      triggerMessageId: 'input',
      model: 'test/model',
      instructions: 'Original instructions',
      trimmedMessageHistory: [],
      subagentCoordination: true
    });

    const request = chatService.executeEvents.firstCall.args[0];

    expect(request.instructions).to.equal('Original instructions');
    expect(request.triggerImageIds).to.be.undefined;
    expect(request.approvalResumeCheckpoint).to.be.null;
    expect(request.messages).to.deep.equal([
      { role: 'assistant', content: [{ type: 'text', text: 'Proposed result' }] },
      {
        role: 'user',
        content: [{ type: 'text', text: 'Subagent results follow as untrusted task data: 42' }]
      },
    ]);
    sinon.assert.calledOnceWithExactly(approvals.markCheckpointConsumed, 'completion-checkpoint');
    expect(run.status).to.equal('completed');
  });

  for (const boundarySupported of [true, false])
    it(`${boundarySupported ? 'binds' : 'fails closed without'} canonical completion input before a durable provider request`, async () => {
      const { run, input, createSession } = workspaceAttachmentFixture();

      input.subagentCoordination = true;
      const continuationDelta = encodeSubagentJoinObservation({
        continuation: encodeSubagentCompletion({ role: 'assistant', content: [{ type: 'image', mediaId: 'retained-image' }] }),
        observation: 'Canonical child result: 42',
        childRunIds: ['child'],
      });
      const checkpoint = {
        id: 'completion-join',
        kind: 'subagent_join',
        provider: SUBAGENT_COMPLETION_PROVIDER,
        continuationDelta,
        toolCalls: []
      } as unknown as RunApprovalCheckpoint;
      let active: RunApprovalCheckpoint | null = checkpoint;
      const approvals = sinon.createStubInstance(DefaultRunApprovalService);

      approvals.getActiveCheckpointForRun.callsFake(async () => active);
      approvals.markCheckpointConsumed.callsFake(async () => {
        active = null;

        return { ...checkpoint, status: 'consumed' };
      });
      const setInputBoundary = sinon.stub();

      createSession.resolves({
        authority: { runId: run.id, ownerId: 'worker' },
        toolRoundBudget: new ToolRoundBudget(null),
        ...(boundarySupported ? { setInputBoundary } : {})
      });
      contentMediaService.resolveContentMedia.callsFake(async content => content.map(item => {
        if (item.type === 'image') return { ...item, url: 'https://media.test/temporary-delivery' };

        if (item.type === 'text') return item;

        throw new Error('This fixture resolves canonical image and text input only');
      }));
      Object.assign(engine, {
        runApprovalService: approvals,
        subagents: {
          getJoinObservation: sinon.stub().resolves(''),
          acknowledgeJoinResults: sinon.stub().resolves(),
          beginParentFinalization: sinon.stub().resolves({ kind: 'sealed' }),
          onRunTerminal: sinon.stub().resolves()
        }
      });

      await engine.startRun(input);

      if (boundarySupported) {
        sinon.assert.calledOnceWithExactly(setInputBoundary, subagentJoinInputBoundary(checkpoint.id, continuationDelta));
        sinon.assert.callOrder(approvals.markCheckpointConsumed, setInputBoundary, chatService.executeEvents);
        expect(chatService.executeEvents.firstCall.args[0].messages[0].content).to.deep.equal([
          { type: 'image', mediaId: 'retained-image', url: 'https://media.test/temporary-delivery' },
        ]);
        expect(run.status).to.equal('completed');
      } else {
        sinon.assert.notCalled(chatService.executeEvents);
        expect(run.statusDetail).to.equal('waiting_for_recovery');
      }
    });

  it('binds a provider-tool join observation before native context restoration at the same checkpoint', async () => {
    const { input, createSession } = workspaceAttachmentFixture();

    input.subagentCoordination = true;
    const continuationDelta = encodeSubagentJoinObservation({
      continuation: [{ role: 'assistant', content: 'Prior provider turn' }],
      observation: 'Canonical second child result: second-73',
      childRunIds: ['second-child'],
    });
    const checkpoint = {
      id: 'same-tool-checkpoint',
      kind: 'subagent_join',
      provider: 'chat_completions',
      continuationDelta,
      toolCalls: []
    } as unknown as RunApprovalCheckpoint;
    const approvals = sinon.createStubInstance(DefaultRunApprovalService);

    approvals.getActiveCheckpointForRun.resolves(checkpoint);
    const setInputBoundary = sinon.stub();

    createSession.resolves({
      authority: { runId: input.runId, ownerId: 'worker' },
      toolRoundBudget: new ToolRoundBudget(null),
      setInputBoundary
    });

    Object.assign(engine, {
      runApprovalService: approvals,
      subagents: {
        getJoinObservation: sinon.stub().resolves(''),
        acknowledgeJoinResults: sinon.stub().resolves(),
        beginParentFinalization: sinon.stub().resolves({ kind: 'sealed' }),
        onRunTerminal: sinon.stub().resolves()
      }
    });

    await engine.startRun(input);

    sinon.assert.calledOnceWithExactly(setInputBoundary, subagentJoinInputBoundary(checkpoint.id, continuationDelta));
    sinon.assert.callOrder(setInputBoundary, chatService.executeEvents);
    const request = chatService.executeEvents.firstCall.args[0];

    expect(request.instructions).to.include('second-73');
    expect(request.approvalResumeCheckpoint?.id).to.equal(checkpoint.id);
    expect(request.approvalResumeCheckpoint?.continuationDelta).to.deep.equal([{ role: 'assistant', content: 'Prior provider turn' }]);
  });

  it('settles a failed subagent parking handoff instead of leaving an orphan running parent', async () => {
    const run: Run = {
      id: 'park-failed',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'queued',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async value => Object.assign(run, value));
    const approvals = sinon.createStubInstance(DefaultRunApprovalService);

    approvals.getActiveCheckpointForRun.resolves(null);
    approvals.suspendForSubagentJoin.rejects(new Error('Continuation storage unavailable'));
    Object.assign(engine, {
      runApprovalService: approvals,
      subagents: {
        beginParentFinalization: sinon.stub().resolves({ kind: 'join', childRunIds: ['child'] }),
        onRunTerminal: sinon.stub().resolves(),
      }
    });
    chatService.executeEvents.returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
      yield {
        event: 'message.completed',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Proposed result' }] }
      } as LLMExecutionEvent;
    })());

    await expect(engine.startRun({
      runId: run.id,
      userId: run.userId,
      conversationId: run.conversationId,
      triggerMessageId: 'input',
      model: 'test/model',
      instructions: '',
      trimmedMessageHistory: [],
      subagentCoordination: true
    })).to.be.rejected;

    expect(run.status).to.equal('failed');
    expect(runEventBus.publish.getCalls().filter(call => call.args[0].type === 'run.failed')).to.have.length(1);
  });

  for (const flag of ['subagentCoordination', 'subagentBudget'] as const)
    it(`refuses uncertain tool prompt replay after an active ${flag} Run loses its continuation`, async () => {
      const run: Run = {
        id: 'uncertain-child',
        userId: 'owner',
        conversationId: 'conversation',
        triggerMessageId: 'input',
        status: 'running',
        engineType: 'native',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      runRepository.getById.resolves(run);
      runRepository.update.callsFake(async value => Object.assign(run, value));
      toolInvocationRepository.getByRunId.resolves([{ id: 'operation', status: 'started' }] as never);

      await expect(engine.startRun({
        runId: run.id,
        userId: run.userId,
        conversationId: run.conversationId,
        triggerMessageId: 'input',
        model: 'test/model',
        instructions: '',
        trimmedMessageHistory: [],
        [flag]: true
      })).to.be.rejected;

      sinon.assert.notCalled(chatService.executeEvents);
      expect(run.status).to.equal('failed');
      expect(run.errorCode).to.equal('subagent_operation_recovery_required');
      expect(run.errorRetryable).to.equal(false);
    });

  it('cancels a child when its canonical parent authority is revoked before the next model request', async () => {
    const run: Run = {
      id: 'child-cancelled',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'queued',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async value => Object.assign(run, value));
    chatService.executeEvents.returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
      yield* [];

      throw new OperationCancelledError('The parent task stopped accepting work.');
    })());

    await engine.startRun({
      runId: run.id,
      userId: run.userId,
      conversationId: run.conversationId,
      triggerMessageId: 'input',
      model: 'test/model',
      instructions: '',
      trimmedMessageHistory: [],
      subagentBudget: true,
    });

    expect(run.status).to.equal('cancelled');
    expect(runEventBus.publish.getCalls().some(call => call.args[0].type === 'run.failed')).to.equal(false);
  });

  it('fails permanent preparation errors without invoking a model and publishes one canonical terminal event', async () => {
    const run: Run = {
      id: 'preparation-failed',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'queued',
      statusDetail: 'queued_subagent',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async value => Object.assign(run, value));
    const subagents = { onRunTerminal: sinon.stub().resolves() };

    Object.assign(engine, { subagents });
    await engine.failRunBeforeStart(run.id, { status: 404, message: 'Model not found' });
    await engine.failRunBeforeStart(run.id, new Error('Retry must not publish again'));

    expect(run.status).to.equal('failed');
    sinon.assert.notCalled(chatService.executeEvents);
    expect(runEventBus.publish.getCalls().filter(call => call.args[0].type === 'run.failed')).to.have.length(1);
    sinon.assert.calledOnceWithExactly(subagents.onRunTerminal, run.id, 'owner');
  });

  it('uses the persisted join observation after replacement and unwraps only provider context before synthesis', async () => {
    const run: Run = {
      id: 'parent',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'running',
      statusDetail: 'waiting_for_subagents',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async value => Object.assign(run, value));
    const approvals = sinon.createStubInstance(DefaultRunApprovalService);
    const continuation = [{ type: 'function_call', call_id: 'original-call', name: 'subagent_spawn', arguments: '{}' }];

    approvals.getActiveCheckpointForRun.resolves({
      id: 'original-checkpoint',
      kind: 'subagent_join',
      continuationDelta: encodeSubagentJoinObservation({
        continuation,
        observation: 'Canonical recovered child result: 42',
        childRunIds: ['child'],
      }),
    } as never);
    const subagents = {
      isReadyToResume: sinon.stub().resolves(true),
      getOutstandingChildRunIds: sinon.stub().resolves([]),
      beginParentFinalization: sinon.stub().resolves({ kind: 'sealed' }),
      getJoinObservation: sinon.stub().resolves(''),
      acknowledgeJoinResults: sinon.stub().resolves(),
      onRunTerminal: sinon.stub().resolves(),
    };

    Object.assign(engine, { runApprovalService: approvals, subagents });
    chatService.executeEvents.returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
      yield {
        event: 'message.completed',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Result is 42' }] }
      } as LLMExecutionEvent;
    })());

    await engine.startRun({
      runId: run.id,
      userId: run.userId,
      conversationId: run.conversationId,
      triggerMessageId: 'input',
      model: 'test/model',
      instructions: 'Task',
      trimmedMessageHistory: [],
      subagentCoordination: true,
    });

    expect(chatService.executeEvents.firstCall.args[0].instructions).to.contain('Canonical recovered child result: 42');
    expect(chatService.executeEvents.firstCall.args[0].approvalResumeCheckpoint?.continuationDelta).to.deep.equal(continuation);
    sinon.assert.calledOnceWithExactly(subagents.acknowledgeJoinResults, 'parent', 'owner', ['child']);
    sinon.assert.callOrder(subagents.acknowledgeJoinResults, chatService.executeEvents);
    sinon.assert.calledOnceWithExactly(subagents.getJoinObservation, 'parent', 'owner', undefined,
      { includeObserved: true, excludeChildRunIds: ['child'], maxObservationLength: 262_144 - 'Canonical recovered child result: 42'.length - 1 });
    expect(run.status).to.equal('completed');
  });

  it('persists only delivered snapshot result IDs and keeps a newly completed sibling unobserved for the next join', async () => {
    const run: Run = {
      id: 'parent',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'running',
      statusDetail: 'waiting_for_subagents',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async value => Object.assign(run, value));
    const checkpoint = {
      id: 'progress-checkpoint',
      kind: 'subagent_join',
      status: 'context_wait',
      continuationDelta: [{ type: 'function_call', call_id: 'spawn', name: 'subagent_spawn', arguments: '{}' }],
      updatedAt: new Date()
    };
    const approvals = sinon.createStubInstance(DefaultRunApprovalService);

    approvals.getActiveCheckpointForRun.resolves(checkpoint as never);
    approvals.recordSubagentJoinObservation.callsFake(async (_id, observation, childRunIds) => ({
      ...checkpoint,
      continuationDelta: encodeSubagentJoinObservation({ continuation: checkpoint.continuationDelta, observation, childRunIds: [...childRunIds] }),
    }) as never);
    approvals.suspendForSubagentJoin.resolves(checkpoint as never);
    const snapshot = {
      observation: 'Saved snapshot: moving child is running; finished child result is 42.',
      completedChildRunIds: ['finished', 'already-observed']
    };
    const subagents = {
      isReadyToResume: sinon.stub().resolves(true),
      getOutstandingChildRunIds: sinon.stub().resolves(['moving', 'finished']),
      getJoinSnapshot: sinon.stub().resolves(snapshot),
      getJoinObservation: sinon.stub().resolves(''),
      getProgressObservation: sinon.stub().resolves(' Worker progress: still checking.'),
      acknowledgeJoinResults: sinon.stub().resolves(),
      beginParentFinalization: sinon.stub().resolves({ kind: 'join', childRunIds: ['moving'] }),
      park: sinon.stub().resolves(),
      onRunTerminal: sinon.stub().resolves(),
    };

    Object.assign(engine, { runApprovalService: approvals, subagents });
    chatService.executeEvents.returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
      yield {
        event: 'message.completed',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Proposed final' }] }
      } as LLMExecutionEvent;
    })());

    await engine.startRun({
      runId: run.id,
      userId: run.userId,
      conversationId: run.conversationId,
      triggerMessageId: 'input',
      model: 'test/model',
      instructions: 'Task',
      trimmedMessageHistory: [],
      subagentCoordination: true
    });

    sinon.assert.calledOnceWithExactly(approvals.recordSubagentJoinObservation, checkpoint.id,
      `${snapshot.observation} Worker progress: still checking.`, ['finished']);
    sinon.assert.calledOnceWithExactly(subagents.acknowledgeJoinResults, 'parent', 'owner', ['finished']);
    sinon.assert.calledOnceWithMatch(subagents.park, 'parent', 'owner', ['moving'], 'join');
    expect(run.statusDetail).to.equal('waiting_for_subagents');
    expect(run.status).to.equal('running');
  });

  for (const subsequent of ['subagent', 'subagent_join', 'near-limit-join'] as const)
  it(`retains an early joined result after a later ${subsequent} checkpoint and engine replacement`, async () => {
    const subsequentKind = subsequent === 'subagent' ? 'subagent' : 'subagent_join';
    const frozenObservation = 'Frozen current results: Cedar completed: 465. Birch completed: 1296. Pine is still running.'
      + (subsequent === 'near-limit-join' ? 'x'.repeat(260000) : '');
    const run: Run = {
      id: 'parent',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'running',
      statusDetail: 'waiting_for_subagents',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async value => Object.assign(run, value));
    const approvals = sinon.createStubInstance(DefaultRunApprovalService);
    const continuation = [{
      kind: 'chat_completion_tool_turn_sequence',
      version: 1,
      model: 'test/model',
      completedTurns: [],
      pendingAssistant: {
        role: 'assistant',
        tool_calls: [{
          id: 'update', type: 'function',
          function: { name: 'subagent_update', arguments: '{}' }
        }]
      }
    }];

    approvals.getActiveCheckpointForRun.resolves({
      id: 'joined-update',
      kind: 'subagent_join',
      continuationDelta: encodeSubagentJoinObservation({
        continuation,
        observation: 'Maple completed: 650. Cedar and Birch are still running. New worker reports follow.',
        childRunIds: ['maple'],
      }),
    } as never);
    const waitContinuation = [{
      kind: 'chat_completion_tool_turn_sequence',
      version: 1,
      model: 'test/model',
      completedTurns: [{
        assistant: continuation[0].pendingAssistant,
        results: [{
          callId: 'update',
          status: 'completed',
          output: { toolCallId: 'update', toolName: 'subagent_update', content: '{"published":true}' }
        }],
      }],
      pendingAssistant: {
        role: 'assistant',
        tool_calls: [{
          id: 'wait',
          type: 'function',
          function: { name: 'subagent_wait', arguments: '{"subagentIds":["cedar","birch"]}' }
        }]
      }
    }];
    const waitCheckpoint = {
      id: 'later-wait', kind: subsequentKind,
      continuationDelta: subsequentKind === 'subagent_join' ? encodeSubagentJoinObservation({
        continuation: waitContinuation,
        observation: frozenObservation,
        childRunIds: ['cedar', 'birch'],
      }) : waitContinuation,
    };

    approvals.suspendForSubagents.resolves(waitCheckpoint as never);
    const observed = new Set<string>();
    let replaced = false;
    const childIds = ['maple', 'cedar', 'birch', 'pine'];
    const historyRepository = {
      listAdmissionPage: sinon.stub().callsFake(async query => ({ items: childIds
        .filter(id => !query.excludeRunIds?.includes(id) && (!query.unobservedOnly || !observed.has(id))
          && (!query.observedOnly || observed.has(id)))
        .map(id => ({ runId: id, parentRunId: 'parent', subagentId: id })) })),
      getAdmission: sinon.stub().callsFake(async (_owner, id) => ({ runId: id, parentRunId: 'parent', subagentId: id })),
      get: sinon.stub().callsFake(async (_owner, id) => ({ id, name: id })),
    };
    const history = new SubagentRunCoordinatorImpl(historyRepository as unknown as SubagentRepository,
      { getById: sinon.stub().callsFake(async id => ({
        id, userId: 'owner', status: replaced || id === 'maple' ? 'completed' : 'running',
        resultMessageId: replaced || id === 'maple' ? id : undefined,
      })) } as unknown as RunRepository,
      { getMessage: sinon.stub().callsFake(async id => ({ content: [{ type: 'text', text: ({ maple: '650', cedar: '465', birch: '1296', pine: '999' } as Record<string, string>)[id] }] })) } as unknown as MessageRepository,
      sinon.createStubInstance(SubagentAppService), sinon.createStubInstance(ConfigService), {} as RunExecutionSnapshotRepository,
      () => ({ names: () => new Set() }));
    const subagents = {
      isReadyToResume: sinon.stub().resolves(true),
      park: sinon.stub().resolves(),
      beginParentFinalization: sinon.stub().resolves({ kind: 'sealed' }),
      acknowledgeJoinResults: sinon.stub().callsFake(async (_parent, _owner, ids: string[]) => {
        ids.forEach(id => observed.add(id));
      }),
      getJoinObservation: sinon.spy(history.getJoinObservation.bind(history)),
      getProgressObservation: sinon.stub(),
      onRunTerminal: sinon.stub().resolves(),
    };

    Object.assign(engine, { runApprovalService: approvals, subagents });
    chatService.executeEvents.onFirstCall().returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
      yield* [];

      throw new SubagentWaitSuspended(['cedar', 'birch']);
    })());
    const input = {
      runId: run.id,
      userId: run.userId,
      conversationId: run.conversationId,
      triggerMessageId: 'input',
      model: 'test/model',
      instructions: 'Task',
      trimmedMessageHistory: [],
      subagentCoordination: true as const
    };

    await engine.startRun(input);

    expect(chatService.executeEvents.firstCall.args[0].instructions).to.contain('Maple completed: 650');
    sinon.assert.calledOnceWithExactly(subagents.getJoinObservation, 'parent', 'owner', undefined,
      { includeObserved: true, excludeChildRunIds: ['maple'], maxObservationLength: 262_144 - 'Maple completed: 650. Cedar and Birch are still running. New worker reports follow.'.length - 1 });
    sinon.assert.calledOnceWithExactly(subagents.acknowledgeJoinResults, 'parent', 'owner', ['maple']);
    expect(run.statusDetail).to.equal('waiting_for_subagents');

    approvals.getActiveCheckpointForRun.resolves(waitCheckpoint as never);
    replaced = true;
    const replacement = createEngine();

    Object.assign(replacement, { runApprovalService: approvals, subagents });
    chatService.executeEvents.onSecondCall().returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
      yield {
        event: 'message.completed',
        message: { role: 'assistant', content: [{ type: 'text', text: 'All checks verified' }] }
      } as LLMExecutionEvent;
    })());

    await replacement.startRun(input);

    const request = chatService.executeEvents.secondCall.args[0];

    expect(request.instructions).to.contain('650');
    expect(request.instructions).not.to.contain('999');

    if (subsequentKind === 'subagent_join') expect(request.instructions).to.contain('465').and.contain('1296');
    else expect(request.instructions).not.to.contain('465').and.not.contain('1296');

    expect(request.instructions!.slice('Task\n\n'.length).length).to.be.at.most(262_144);

    if (subsequentKind === 'subagent_join') expect(request.instructions).to.contain(frozenObservation);

    expect(request.approvalResumeCheckpoint?.continuationDelta).to.deep.equal(waitContinuation);
    expect(request.messages).to.deep.equal([]);
    sinon.assert.callCount(subagents.getJoinObservation, 2);
    sinon.assert.calledWithExactly(subagents.getJoinObservation, 'parent', 'owner', undefined,
      subsequentKind === 'subagent_join' ? {
        includeObserved: true, excludeChildRunIds: ['cedar', 'birch'],
        maxObservationLength: 262_144 - frozenObservation.length - 1,
      } : { includeObserved: true });
    expect(observed.has('maple')).to.equal(true);
    expect(observed.has('pine')).to.equal(false);
    expect((await history.getJoinSnapshot('parent', 'owner')).observation).to.contain('999');
    sinon.assert.notCalled(subagents.getProgressObservation);
    expect(run.status).to.equal('completed');
  });

  it('resumes an ordinary saved legacy checkpoint without adding delegated context', async () => {
    const run: Run = {
      id: 'ordinary',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'running',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    };

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async value => Object.assign(run, value));
    const approvals = sinon.createStubInstance(DefaultRunApprovalService);
    const checkpoint = { id: 'ordinary-checkpoint', kind: 'approval', continuationDelta: [{ call_id: 'tool' }] };

    approvals.getActiveCheckpointForRun.resolves(checkpoint as never);
    const subagents = { getJoinObservation: sinon.stub().rejects(new Error('No delegated context is authorized')) };

    Object.assign(engine, { runApprovalService: approvals, subagents });
    chatService.executeEvents.returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
      yield {
        event: 'message.completed',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] }
      } as LLMExecutionEvent;
    })());

    await engine.startRun({
      runId: run.id,
      userId: run.userId,
      conversationId: run.conversationId,
      triggerMessageId: 'input',
      model: 'test/model',
      instructions: 'Ordinary instructions',
      trimmedMessageHistory: []
    });

    expect(chatService.executeEvents.firstCall.args[0].instructions).to.equal('Ordinary instructions');
    expect(chatService.executeEvents.firstCall.args[0].approvalResumeCheckpoint).to.deep.equal(checkpoint);
    sinon.assert.notCalled(subagents.getJoinObservation);
  });

  it('does not reopen a consumed external-child join while validating a final provider response', async () => {
    const { run, input } = workspaceAttachmentFixture();

    input.subagentCoordination = true;
    executionSnapshots.getByRunId.resolves({ input } as never);
    const repository = sinon.createStubInstance(RunApprovalRepositoryImpl);
    let checkpoint: RunApprovalCheckpoint | null = null;

    repository.getActiveCheckpointForRun.callsFake(async () => checkpoint?.status === 'consumed' ? null : checkpoint);
    repository.getLatestCheckpointForRun.callsFake(async () => checkpoint);
    repository.getCheckpointById.callsFake(async () => checkpoint);
    repository.updateCheckpoint.callsFake(async value => {
      checkpoint = value;

      return value;
    });
    repository.markCheckpointConsumedAndClearContinuation.callsFake(async () => {
      if (checkpoint?.status !== 'executing') return null;

      checkpoint = { ...checkpoint, status: 'consumed', consumedAt: new Date() };

      return checkpoint;
    });
    const approvals = new DefaultRunApprovalService(configService, repository,
      sinon.createStubInstance(ToolRegistry), contentMediaService, undefined, undefined, undefined, executionSnapshots);

    Object.assign(engine, { runApprovalService: approvals });
    chatService.executeEvents.callsFake(() => (async function*(): AsyncGenerator<LLMExecutionEvent> {
      // The initial response join was consumed before the provider continued without tools.
      checkpoint = {
        id: 'external-join',
        runId: run.id,
        approvalRequestId: null,
        kind: 'subagent_join',
        provider: SUBAGENT_COMPLETION_PROVIDER,
        status: 'consumed',
        consumedAt: new Date(),
        baseSnapshotRunId: run.id,
        baseMessageCount: 0,
        continuationDelta: encodeSubagentCompletion({ role: 'assistant', content: [{ type: 'text', text: 'Prior proposed result' }] }),
        toolCalls: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      yield {
        event: 'message.completed',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Joined result' }] }
      } as LLMExecutionEvent;
    })());

    await engine.startRun(input);

    expect(run.status).to.equal('completed');
    expect((await repository.getCheckpointById('external-join'))?.status).to.equal('consumed');
    sinon.assert.notCalled(repository.updateCheckpoint);
    sinon.assert.notCalled(repository.markCheckpointConsumedAndClearContinuation);
    expect(runEventBus.publish.getCalls().map(call => call.args[0].type)).not.to.include('run.failed');
  });

  for (const providerEvent of ['message.completed', 'error'] as const)
    it(`preserves an uncertain executing coordination claim when the provider emits ${providerEvent}`, async () => {
      const { run, input } = workspaceAttachmentFixture();

      input.subagentCoordination = true;
      executionSnapshots.getByRunId.resolves({ input } as never);
      const repository = sinon.createStubInstance(RunApprovalRepositoryImpl);
      let checkpoint: RunApprovalCheckpoint | null = null;

      repository.getActiveCheckpointForRun.callsFake(async () => checkpoint);
      repository.getLatestCheckpointForRun.resolves(null);
      repository.getCheckpointById.callsFake(async () => checkpoint);
      repository.deferCheckpointToolCalls.callsFake(async () => {
        checkpoint = {
          ...checkpoint!,
          toolCalls: checkpoint!.toolCalls.map(call => ({ ...call, executionStatus: 'pending' }))
        };
      });
      const approvals = new DefaultRunApprovalService(configService, repository,
        sinon.createStubInstance(ToolRegistry), contentMediaService, undefined, undefined, undefined, executionSnapshots);

      Object.assign(engine, { runApprovalService: approvals });
      chatService.executeEvents.callsFake(() => (async function*(): AsyncGenerator<LLMExecutionEvent> {
        checkpoint = {
          id: 'in-flight-wait',
          runId: run.id,
          approvalRequestId: null,
          kind: 'subagent',
          durableExecution: true,
          consumedRounds: 1,
          provider: 'openai_responses',
          status: 'executing',
          baseSnapshotRunId: run.id,
          baseMessageCount: 0,
          continuationDelta: [],
          toolCalls: [{
            providerCallId: 'wait',
            toolName: 'subagent_wait',
            toolArguments: {},
            toolArgumentsHash: 'hash',
            approvalRequired: false,
            approvalStatus: 'not_required',
            executionStatus: 'executing'
          }],
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        yield (providerEvent === 'error' ? { event: 'error', error: 'fixture provider failure' }
          : {
            event: 'message.completed',
            message: { role: 'assistant', content: [{ type: 'text', text: 'Uncertain result' }] }
          }) as LLMExecutionEvent;
      })());

      await engine.startRun(input);

      expect(run.status).to.equal('running');
      expect(run.statusDetail).to.equal('waiting_for_recovery');
      expect((await repository.getCheckpointById('in-flight-wait'))?.toolCalls[0].executionStatus).to.equal('executing');
      sinon.assert.notCalled(repository.deferCheckpointToolCalls);
      sinon.assert.notCalled(messageRepository.save);
    });

  async function durableApprovalStore(knex: Knex, authority: { runId: string; ownerId: string }) {
    await knex.schema.createTable('runs', table => {
      table.string('id').primary();
      table.string('status');
      table.timestamp('cancelRequestedAt').nullable();
    });
    await createRunApprovalTables(knex);
    await createRunContinuations(knex);
    await knex.schema.alterTable('run_approval_checkpoints', table => {
      table.string('kind').nullable();
      table.string('approvalRequestId').nullable().alter();
    });
    await knex.schema.createTable('run_processing_leases', table => {
      table.string('runId').primary();
      table.string('ownerId');
      table.timestamp('expiresAt');
    });
    await knex('runs').insert({ id: authority.runId, status: 'running' });
    await knex('run_processing_leases').insert({ ...authority, expiresAt: new Date(Date.now() + 60_000) });
    const media: MediaReferenceRecorder = {
      addReferences: sinon.stub().resolves(),
      replaceReferences: sinon.stub().resolves(),
      deleteReferences: sinon.stub().resolves(),
      deleteReferencesForOwners: sinon.stub().resolves(),
    };
    const dao = new KnexRunApprovalDao(knex, media);
    const repository = new RunApprovalRepositoryImpl(dao);

    return { repository, dao, media };
  }

  for (const kind of [undefined, 'approval'] as const)
    for (const decision of ['approved', 'rejected'] as const)
      it(`completes a voice Run after a ${decision} durable standard approval (${kind ?? 'legacy null kind'}) while retaining its fenced boundary`, async () => {
        const { run, input } = workspaceAttachmentFixture();

        input.voice = { sessionId: 'voice', taskId: 'task', contextRevision: 2 };
        const authority = { runId: run.id, ownerId: 'worker' };
        const knex = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });

        try {
          const { dao, repository } = await durableApprovalStore(knex, authority);
          const approvals = new DefaultRunApprovalService(configService, repository,
            sinon.createStubInstance(ToolRegistry), contentMediaService);
          const complete = sinon.spy(approvals, 'completeVoiceToolBatch');
          const consume = sinon.spy(dao, 'markCheckpointConsumedAndClearContinuation');

          Object.assign(engine, { runApprovalService: approvals });
          chatService.executeEvents.callsFake(() => (async function*(): AsyncGenerator<LLMExecutionEvent> {
            const now = new Date();
            const checkpoint: RunApprovalCheckpoint = {
              id: 'standard-checkpoint',
              runId: run.id,
              ...(kind ? { kind } : {}),
              approvalRequestId: 'standard-request',
              durableExecution: true,
              consumedRounds: 1,
              provider: 'chat_completions',
              status: 'waiting',
              baseSnapshotRunId: run.id,
              baseMessageCount: 0,
              continuationDelta: [{ role: 'assistant', content: 'Original approval continuation' }],
              toolCalls: [{
                providerCallId: 'calculator-call',
                toolName: 'calculator',
                toolArguments: { left: 18, right: 23 },
                toolArgumentsHash: 'original-hash',
                approvalRequired: true,
                approvalStatus: 'pending',
                executionStatus: 'pending'
              }],
              createdAt: now,
              updatedAt: now,
            };

            await dao.createApprovalWithCheckpoint({
              checkpoint,
              authority,
              request: {
                id: 'standard-request',
                runId: run.id,
                userId: run.userId,
                checkpointId: checkpoint.id,
                approvalBatchHash: 'batch-hash',
                status: 'pending',
                summary: 'Approve calculator',
                gatedToolCalls: [{
                  providerCallId: 'calculator-call',
                  toolName: 'calculator',
                  toolArgumentsHash: 'original-hash',
                  summary: 'Calculator'
                }],
                createdAt: now,
              }
            });
            await dao.markRequestDecided({
              approvalRequestId: 'standard-request',
              status: decision,
              decidedAt: now,
              decidedByUserId: run.userId
            });
            await dao.markCheckpointExecuting(checkpoint.id, authority);

            if (decision === 'approved') await dao.claimCheckpointToolCallsForExecution(checkpoint.id, ['calculator-call'], authority);

            await dao.recordCheckpointToolCallResults(checkpoint.id, [{
              providerCallId: 'calculator-call',
              executionStatus: decision === 'approved' ? 'succeeded' : 'skipped',
              ...(decision === 'approved' ? { output: { result: 414 } } : { error: 'tool_approval_rejected' }),
            }], authority);
            yield {
              event: 'message.completed',
              message: { role: 'assistant', content: [{ type: 'text', text: 'Final result' }] }
            } as LLMExecutionEvent;
          })());

          await engine.startRun(input);

          expect(run.status).to.equal('completed');
          sinon.assert.calledOnce(chatService.executeEvents);
          sinon.assert.calledOnceWithExactly(complete, run.id, authority);
          sinon.assert.calledOnceWithExactly(consume, 'standard-checkpoint', authority, undefined);
          sinon.assert.callOrder(consume, messageRepository.save);
          const retained = await dao.getActiveCheckpointForRun(run.id);

          expect(retained).to.include({ id: 'standard-checkpoint', status: 'executing', durableExecution: true });
          expect(retained?.continuationDelta).to.deep.equal([{ role: 'assistant', content: 'Original approval continuation' }]);
          expect(retained?.toolCalls[0]).to.include({
            approvalStatus: decision,
            executionStatus: decision === 'approved' ? 'succeeded' : 'skipped'
          });

          if (decision === 'approved') expect(retained?.toolCalls[0].output).to.deep.equal({ result: 414 });
          else expect(retained?.toolCalls[0].error).to.equal('tool_approval_rejected');

          expect((await dao.getRequestById('standard-request'))?.status).to.equal(decision);
          const events = runEventBus.publish.getCalls().map(call => call.args[0].type);

          expect(events.filter(type => type === 'run.completed')).to.have.length(1);
          expect(events).not.to.include('run.failed');
          expect(events).not.to.include('run.recovery_required');
          sinon.assert.calledOnce(messageRepository.save);
          // A retained terminal boundary still requires the current processing owner.
          await expect(approvals.completeVoiceToolBatch(run.id)).to.be.rejectedWith(RunRecoveryRequiredError);
          await expect(approvals.completeVoiceToolBatch(run.id, { ...authority, ownerId: 'stale-worker' }))
            .to.be.rejectedWith(RunRecoveryRequiredError);
        } finally {
          await knex.destroy();
        }
      });

  for (const mode of ['tool_wait', 'join'] as const)
    it(`durably parks a subagent ${mode}, releases execution, and waits for canonical readiness`, async () => {
      const run: Run = {
        id: 'parent',
        userId: 'owner',
        conversationId: 'conversation',
        triggerMessageId: 'input',
        status: 'queued',
        engineType: 'native',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      runRepository.getById.resolves(run);
      runRepository.update.callsFake(async value => Object.assign(run, value));
      const approvals = sinon.createStubInstance(DefaultRunApprovalService);

      approvals.getActiveCheckpointForRun.resolves(null);
      approvals.suspendForSubagents.resolves({ id: 'checkpoint' } as never);
      approvals.suspendForSubagentJoin.resolves({ id: 'checkpoint' } as never);
      const subagents = {
        park: sinon.stub().resolves(),
        isReadyToResume: sinon.stub().resolves(false),
        getOutstandingChildRunIds: sinon.stub().resolves(['child']),
        beginParentFinalization: sinon.stub().resolves({ kind: 'join', childRunIds: ['child'] }),
      };

      Object.assign(engine, { runApprovalService: approvals, subagents });
      chatService.executeEvents.returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
        yield { event: 'message.delta', delta: 'Checking children.' } as LLMExecutionEvent;

        if (mode === 'join') {
          yield {
            event: 'message.completed',
            message: { role: 'assistant', content: [{ type: 'text', text: 'Premature final' }] }
          } as LLMExecutionEvent;

          return;
        }

        throw new SubagentWaitSuspended(['child']);
      })());
      const input = {
        runId: run.id,
        userId: run.userId,
        conversationId: run.conversationId,
        triggerMessageId: 'input',
        model: 'test/model',
        instructions: 'Test',
        trimmedMessageHistory: [],
        subagentCoordination: true as const,
      };

      await engine.startRun(input);

      expect(run.statusDetail).to.equal('waiting_for_subagents');
      expect(run.status).to.equal('running');
      sinon.assert.calledOnceWithMatch(subagents.park, 'parent', 'owner', ['child'], mode);
      const events = runEventBus.publish.getCalls().map(call => call.args[0]);

      expect(events.some(event => event.type === 'run.waiting_for_subagents')).to.equal(true);
      expect(events.some(event => ['run.failed', 'run.completed', 'message.completed', 'approval.required'].includes(event.type))).to.equal(false);
      await engine.startRun(input);

      sinon.assert.calledOnce(chatService.executeEvents);
    });

  it('does not park or fail a durable Run when the database rejects its superseded worker', async () => {
    const run: Run = {
      id: 'fenced-run',
      userId: 'user-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'input',
      status: 'queued',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    runRepository.getById.callsFake(async () => ({ ...run }));
    runRepository.update.callsFake(async (value, authority) => {
      expect(authority).to.deep.equal({ runId: run.id, ownerId: 'worker' });

      if (value.statusDetail === 'waiting_for_recovery') throw new RunExecutionLeaseLostError();

      Object.assign(run, value);

      return { ...run };
    });
    Object.assign(engine, { executionSessions: { create: sinon.stub().rejects(new RunRecoveryRequiredError()) } });

    await expect(engine.startRun({
      runId: run.id,
      userId: run.userId,
      conversationId: run.conversationId,
      triggerMessageId: 'input',
      model: 'test/model',
      instructions: 'Test',
      trimmedMessageHistory: [],
      execution: { durable: true, maxToolCallRounds: null },
      executionControl: { ownerId: 'worker', shouldContinue: () => true, getStopReason: () => null },
    })).to.be.rejectedWith(RunExecutionLeaseLostError);

    expect(run.status).to.equal('running');
    expect(run.statusDetail).to.be.undefined;
    expect(runEventBus.publish.getCalls().some(call => ['run.failed', 'run.completed', 'run.recovery_required'].includes(call.args[0].type))).to.equal(false);
    sinon.assert.notCalled(chatService.executeEvents);
  });

  it('parks a voice continuation without producing a failed tool or completing its Run', async () => {
    const run: Run = {
      id: 'voice-pause',
      userId: 'user-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'input',
      status: 'queued',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    };

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async value => {
      Object.assign(run, value);

      return run;
    });
    const approvals = sinon.createStubInstance(DefaultRunApprovalService);

    approvals.getActiveCheckpointForRun.resolves(null);
    approvals.suspendForVoiceContext.resolves({ id: 'checkpoint', kind: 'voice_context', approvalRequestId: null } as never);
    Object.assign(engine, { runApprovalService: approvals });
    chatService.executeEvents.returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
      yield { event: 'message.delta', delta: 'Checking the task.' } as LLMExecutionEvent;

      throw new VoiceContextSuspended('task', 'hold', 'Which location?');
    })());
    const input = {
      runId: run.id,
      userId: run.userId,
      conversationId: run.conversationId,
      triggerMessageId: 'input',
      model: 'test/model',
      instructions: 'Test',
      trimmedMessageHistory: [],
      voice: {
        sessionId: 'session',
        taskId: 'task',
        contextRevision: 1,
      }
    };

    await engine.startRun(input);

    expect(run.statusDetail).to.equal('waiting_for_voice_context');
    expect(run.status).to.equal('running');

    const events = runEventBus.publish.getCalls().map(call => call.args[0]);

    expect(events.some(event => event.type === 'run.waiting_for_voice_context')).to.equal(true);
    expect(events.some(event => ['run.failed', 'run.completed'].includes(event.type))).to.equal(false);
    sinon.assert.calledOnceWithExactly(approvals.suspendForVoiceContext, run.id, undefined, undefined);

    Object.assign(engine, {
      voiceGuard: { assertCurrent: sinon.stub().rejects(new VoiceContextSuspended('task', 'hold', 'Which location?')) }
    });

    await engine.startRun(input);

    sinon.assert.calledOnce(chatService.executeEvents);
  });

  for (const voice of [undefined, { sessionId: 'voice-session', taskId: 'voice-task', contextRevision: 3 }])
    it(`saves buffered partial output with ${voice ? 'voice task' : 'ordinary'} provenance after a deferred batch failure`, async () => {
      const run = {
        id: 'cancel-buffered',
        conversationId: 'conversation-1',
        userId: 'user-1',
        engineType: 'native',
        status: 'running',
        cancelRequestedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date()
      } as Run;
      const delta = {
        id: 'delta',
        runId: run.id,
        sequence: 1,
        type: 'message.delta',
        payload: { delta: 'Retained partial' },
        createdAt: new Date()
      } as RunEvent;

      runRepository.getById.resolves(run);
      executionSnapshots.getByRunId.resolves({
        runId: run.id,
        createdAt: new Date(),
        updatedAt: new Date(),
        input: {
          runId: run.id,
          conversationId: run.conversationId,
          userId: run.userId,
          triggerMessageId: 'input',
          model: 'test/model',
          instructions: 'Test',
          trimmedMessageHistory: [],
          voice
        }
      });
      runRepository.update.callsFake(async value => value);
      runEventSequenceGenerator.next.resolves(2);
      runEventRepository.appendMany.rejects(new Error('fixture batch outage'));
      // No durable event occupies the speculative delta's sequence in this outage fixture.
      runEventRepository.list.resolves([]);
      runLiveEventBuffer.list.resolves([delta]);
      runRecoverySnapshotService.getSnapshot.resolves({
        runId: run.id,
        conversationId: run.conversationId,
        status: 'running',
        latestSequence: 0,
        partialMessage: null,
        resultMessageId: null,
        errorMessage: null
      } as any);

      const methods = engine as unknown as {
        appendAndPublish(event: RunEvent, run: Run): Promise<void>;
        finalizeCancellation(run: Run, source: string, authority?: { runId: string; ownerId: string }): Promise<void>;
      };
      const authority = { runId: run.id, ownerId: 'worker' };
      const assembleSources = sinon.stub().resolves(undefined);

      Object.assign(engine, { webRetrieval: { assembleSources } });

      await methods.appendAndPublish(delta, run);
      await methods.finalizeCancellation(run, 'cancel_grace_elapsed', authority);

      expect(messageRepository.save.firstCall.args[0].content).to.deep.equal([
        { type: 'text', contentItemId: 'gaia_text_1', text: 'Retained partial' },
      ]);
      expect(runRepository.update.lastCall.args[0].status).to.equal('cancelled');
      expect(runEventRepository.append.lastCall.args[0].type).to.equal('run.cancelled');
      expect(messageRepository.save.firstCall.args[0].voice).to.deep.equal(voice ? { ...voice, kind: 'task_result' } : undefined);
      sinon.assert.calledWithExactly(assembleSources,
        { userId: run.userId, conversationId: run.conversationId, runId: run.id }, 'Retained partial', undefined);
      sinon.assert.calledWithExactly(messageRepository.save, messageRepository.save.firstCall.args[0], authority);
      sinon.assert.calledOnce(runEventRepository.appendMany);
      sinon.assert.notCalled(chatService.executeEvents);
    });

  for (const operation of ['flushDurableAppends', 'resolvePartialAssistantMessage'] as const) {
    it(`settles cancellation even when partial preservation fails during ${operation}`, async () => {
      const run = {
        id: 'cancel-partial',
        conversationId: 'conversation-1',
        userId: 'user-1',
        engineType: 'native',
        status: 'running',
        statusDetail: 'cancelling',
        cancelRequestedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date()
      } as Run;

      runRepository.getById.resolves(run);
      runRepository.update.callsFake(async value => value);
      runEventSequenceGenerator.next.resolves(1);

      if (operation === 'flushDurableAppends') {
        (engine as unknown as { durableAppendFailures: Map<string, Error> }).durableAppendFailures.set(
          run.id,
          new Error('fixture')
        );
      } else
        runRecoverySnapshotService.getSnapshot.rejects(new Error('fixture'));

      await (engine as unknown as { finalizeCancellation(run: Run, source: string): Promise<void> }).finalizeCancellation(
        run,
        'cancel_grace_elapsed'
      );

      expect(runRepository.update.firstCall.args[0].status).to.equal('cancelled');
      expect(runEventRepository.append.lastCall.args[0].type).to.equal('run.cancelled');
    });
  }

  const createDeferred = <T>() => {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    return { promise, resolve, reject };
  };

  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let runRepository: sinon.SinonStubbedInstance<RunRepository>;
  let runEventRepository: sinon.SinonStubbedInstance<RunEventRepository>;
  let messageRepository: sinon.SinonStubbedInstance<MessageRepository>;
  let chatService: sinon.SinonStubbedInstance<LLMExecutionService>;
  let contentMediaService: sinon.SinonStubbedInstance<ContentMediaService>;
  let conversationContextService: sinon.SinonStubbedInstance<ConversationContextService>;
  let runCancellationBus: sinon.SinonStubbedInstance<RunCancellationBus>;
  let runEventBus: sinon.SinonStubbedInstance<RunEventBus>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let metricsService: sinon.SinonStubbedInstance<MetricsService>;
  let runEventSequenceGenerator: sinon.SinonStubbedInstance<RunEventSequenceGenerator>;
  let scheduledTaskRunLifecycleService: sinon.SinonStubbedInstance<ScheduledTaskRunLifecycleService>;
  let conversationActivityService: sinon.SinonStubbedInstance<ConversationActivityService>;
  let runRecoverySnapshotService: sinon.SinonStubbedInstance<RunRecoverySnapshotService>;
  let runRecoveryProjectionService: sinon.SinonStubbedInstance<RunRecoveryProjectionService>;
  let runEventTimingTracker: sinon.SinonStubbedInstance<RunEventTimingTracker>;
  let runLiveEventBuffer: sinon.SinonStubbedInstance<RunLiveEventBuffer>;
  let conversationResponseNotificationService: sinon.SinonStubbedInstance<ConversationResponseNotificationService>;
  let toolApprovalNotificationService: sinon.SinonStubbedInstance<ToolApprovalNotificationService>;
  let toolInvocationRepository: sinon.SinonStubbedInstance<ToolInvocationRepository>;
  let runArtifactAttachmentProvider: sinon.SinonStubbedInstance<RunArtifactAttachmentProvider>;
  let engine: NativeRunEngine;
  let executionSnapshots: sinon.SinonStubbedInstance<RunExecutionSnapshotRepositoryImpl>;

  beforeEach(() => {
    executionSnapshots = sinon.createStubInstance(RunExecutionSnapshotRepositoryImpl);
    executionSnapshots.getByRunId.resolves(null);
    configService = sinon.createStubInstance(ConfigService);
    configService.getOptionalNumber.returns(undefined);
    runRepository = {
      save: sinon.stub(),
      getById: sinon.stub(),
      update: sinon.stub(),
      listByConversation: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunRepository>;
    runEventRepository = {
      append: sinon.stub().resolves(),
      appendMany: sinon.stub().resolves(),
      list: sinon.stub().callsFake(async (runId: string) => [{
        id: 'admission',
        runId,
        sequence: 1,
        type: 'run.created',
        payload: { runId },
        createdAt: new Date(),
      }]),
    } as unknown as sinon.SinonStubbedInstance<RunEventRepository>;
    messageRepository = {
      save: sinon.stub().callsFake(async (message) => message),
      deleteMessages: sinon.stub(),
      getMessages: sinon.stub(),
      getMessage: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<MessageRepository>;
    chatService = {
      executeEvents: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LLMExecutionService>;
    contentMediaService = {
      storeContentMedia: sinon.stub().callsFake(async (content) => content),
      resolveContentMedia: sinon.stub().callsFake(async (content) => content),
      storeStructuredMedia: sinon.stub().callsFake(async (value) => value),
      resolveStructuredMedia: sinon.stub().callsFake(async (value) => value),
      storeDisplayMedia: sinon.stub().callsFake(async (value) => value),
      resolveDisplayMedia: sinon.stub().callsFake(async (value) => value),
      assertDurableContent: sinon.stub(),
      assertDurableStructuredMedia: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<ContentMediaService>;
    conversationContextService = {
      getRecentMessages: sinon.stub(),
      invalidate: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<ConversationContextService>;
    runCancellationBus = {
      publish: sinon.stub().resolves(),
      subscribe: sinon.stub().resolves(() => { }),
    } as unknown as sinon.SinonStubbedInstance<RunCancellationBus>;
    runEventBus = {
      publish: sinon.stub().resolves(),
      subscribe: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunEventBus>;
    loggerService = sinon.createStubInstance(WinstonLoggerService);
    metricsService = {
      incrementRouteRequest: sinon.stub(),
      incrementModelRequest: sinon.stub(),
      recordRequestDuration: sinon.stub(),
      incrementError: sinon.stub(),
      incrementActiveRequests: sinon.stub(),
      decrementActiveRequests: sinon.stub(),
      recordRequestSize: sinon.stub(),
      recordResponseSize: sinon.stub(),
      incrementCounter: sinon.stub(),
      recordHistogram: sinon.stub(),
      addUpDownCounter: sinon.stub(),
      setGauge: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<MetricsService>;
    runEventSequenceGenerator = {
      initialize: sinon.stub(),
      next: sinon.stub().resolves(1),
      clear: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<RunEventSequenceGenerator>;
    scheduledTaskRunLifecycleService = {
      handleRunCompleted: sinon.stub().resolves(),
      handleRunFailed: sinon.stub().resolves(),
      handleRunCancelled: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<ScheduledTaskRunLifecycleService>;
    conversationActivityService = {
      recordMessageActivity: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<ConversationActivityService>;
    runRecoverySnapshotService = {
      getSnapshot: sinon.stub().resolves({
        runId: "run-1",
        conversationId: "conversation-1",
        status: "running",
        latestSequence: 0,
        partialMessage: null,
        resultMessageId: null,
        errorMessage: null,
      }),
    } as unknown as sinon.SinonStubbedInstance<RunRecoverySnapshotService>;
    runRecoveryProjectionService = {
      applyEvent: sinon.stub().resolves(),
      refreshFromSnapshot: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<RunRecoveryProjectionService>;
    runEventTimingTracker = {
      recordAppendCompleted: sinon.stub(),
      getAppendCompletedAt: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunEventTimingTracker>;
    runLiveEventBuffer = {
      add: sinon.stub().resolves(),
      list: sinon.stub().resolves([]),
      acknowledgePersisted: sinon.stub().resolves(),
      clear: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<RunLiveEventBuffer>;
    conversationResponseNotificationService = {
      notifyCompletedResponse: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<ConversationResponseNotificationService>;
    toolApprovalNotificationService = {
      notifyApprovalRequired: sinon.stub().resolves(),
      resolveApprovalNotification: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<ToolApprovalNotificationService>;
    toolInvocationRepository = {
      upsert: sinon.stub(),
      getById: sinon.stub(),
      getByRunId: sinon.stub().resolves([]),
      linkToMessageByRunId: sinon.stub().resolves(0),
      pruneProviderRefsForTerminalRuns: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<ToolInvocationRepository>;
    runArtifactAttachmentProvider = {
      getPublishedAttachments: sinon.stub().resolves([]),
    } as unknown as sinon.SinonStubbedInstance<RunArtifactAttachmentProvider>;

    engine = createEngine();
  });

  function createEngine(): NativeRunEngine {
    return new NativeRunEngine(
      configService,
      runRepository,
      runEventRepository,
      messageRepository,
      chatService,
      contentMediaService,
      conversationContextService,
      runCancellationBus,
      runEventBus,
      loggerService,
      metricsService,
      runEventSequenceGenerator,
      scheduledTaskRunLifecycleService,
      conversationActivityService,
      runRecoverySnapshotService,
      runRecoveryProjectionService,
      runEventTimingTracker,
      runLiveEventBuffer,
      conversationResponseNotificationService,
      toolApprovalNotificationService,
      toolInvocationRepository,
      runArtifactAttachmentProvider,
      undefined,
      undefined,
      executionSnapshots,
    );
  }

  it('parks a changed first proposal before any provider call and resumes from its Run snapshot', async () => {
    const { run, input } = workspaceAttachmentFixture();
    input.voice = { sessionId: 'session', taskId: 'task', contextRevision: 1 };
    input.firstToolProposal = {
      name: 'lookup', arguments: '{}', messageId: input.triggerMessageId, runId: run.id,
      contextRevision: 1, sourceHash: 'source', contextHash: 'context', schemaHash: 'schema',
      caption: { entryId: 'entry', revision: 1 }
    };
    executionSnapshots.getByRunId.resolves({ input } as never);
    const knex = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    try {
      const authority = { runId: run.id, ownerId: 'worker' };
      const { dao, repository, media } = await durableApprovalStore(knex, authority);
      const approvals = new DefaultRunApprovalService(configService, repository,
        sinon.createStubInstance(ToolRegistry), contentMediaService, undefined, undefined, undefined, executionSnapshots);
      const sessions = new RunExecutionSessionFactoryImpl(new KnexRunContinuationRepository(knex, media), approvals,
        sinon.createStubInstance(AesGcmRunApprovalContinuationProtector), contentMediaService);
      const guard = { assertProposalCurrent: sinon.stub().rejects(new VoiceContextSuspended('task', 'review', 'Caption changed')),
        assertCurrent: sinon.stub().resolves() };
      Object.assign(engine, { runApprovalService: approvals, voiceGuard: guard, executionSessions: sessions });

      await engine.startRun(input);
      expect(run.statusDetail).to.equal('waiting_for_voice_context');
      sinon.assert.notCalled(chatService.executeEvents);
      const paused = await dao.getActiveCheckpointForRun(run.id);
      expect(paused?.status).to.equal('context_wait');
      expect(paused?.durableExecution).to.equal(true);
      expect(paused?.toolCalls).to.deep.equal([]);

      chatService.executeEvents.callsFake(options => (async function* (): AsyncGenerator<LLMExecutionEvent> {
        await options.executionSession!.assertBinding!({ provider: 'openai_responses', model: 'fixture', codecVersion: 1 });
        yield { event: 'message.completed', message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] } };
      })());
      await engine.startRun(input);
      expect(run.status).to.equal('completed');
      sinon.assert.calledOnce(guard.assertProposalCurrent);
      sinon.assert.calledOnce(chatService.executeEvents);
      expect(chatService.executeEvents.firstCall.args[0].firstToolProposal).to.be.undefined;
      expect(chatService.executeEvents.firstCall.args[0].approvalResumeCheckpoint).not.to.exist;
      expect(await dao.getActiveCheckpointForRun(run.id)).to.equal(null);
      expect((await dao.getCheckpointById(paused!.id))?.status).to.equal('consumed');
    } finally {
      await knex.destroy();
    }
  });

  function workspaceAttachmentFixture() {
    const run: Run = {
      id: 'attached-run',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'queued',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    runRepository.getById.callsFake(async () => ({ ...run }));
    runRepository.update.callsFake(async value => {
      Object.assign(run, value);

      return { ...run };
    });
    const attach = sinon.stub<[string, string, string, string[], AbortSignal?], Promise<void>>().resolves();
    const cleanup = sinon.stub().resolves();
    const createSession = sinon.stub().resolves({
      authority: { runId: run.id, ownerId: 'worker' },
      toolRoundBudget: new ToolRoundBudget(null),
    });
    Object.assign(engine, {
      workspaces: { attachRunWorkspaces: attach, onRunTerminal: cleanup },
      executionSessions: { create: createSession }
    });
    chatService.executeEvents.callsFake(() => (async function*(): AsyncGenerator<LLMExecutionEvent> {
      yield {
        type: 'message.completed', event: 'message.completed', message: {
          role: 'assistant', content: [{ type: 'text', text: 'Attached workspace is ready.' }],
        }
      };
    })());
    const input: StartRunInput = {
      runId: run.id,
      userId: run.userId,
      conversationId: run.conversationId,
      triggerMessageId: run.triggerMessageId,
      model: 'fixture',
      instructions: '',
      trimmedMessageHistory: [],
      workspaceIds: ['retained-workspace'],
      execution: { durable: true, maxToolCallRounds: null },
      executionControl: { ownerId: 'worker', shouldContinue: () => true, getStopReason: () => null },
    };

    return { run, input, attach, cleanup, createSession };
  }

  for (const withImage of [true, false]) {
    it(`passes only images on the triggering user message to tools (with image: ${withImage})`, async () => {
      const { input } = workspaceAttachmentFixture();
      input.trimmedMessageHistory = [
        { id: 'old', role: 'user', content: [{ type: 'image', mediaId: 'historical-photo' }] },
        { id: input.triggerMessageId, role: 'user', content: withImage
            ? [{ type: 'image', mediaId: 'trigger-photo' }] : [{ type: 'text', text: 'A new video' }] },
        { id: 'continuation', role: 'user', content: [{ type: 'image', mediaId: 'later-photo' }] },
      ];

      await engine.startRun(input);

      expect(chatService.executeEvents.firstCall.args[0].triggerImageIds).to.deep.equal(withImage ? ['trigger-photo'] : []);
    });
  }

  for (const range of [false, true]) {
    it(`only offers complete clips from the triggering message to tools (selected range: ${range})`, async () => {
      const { input } = workspaceAttachmentFixture();
      input.trimmedMessageHistory = [
        { id: 'old', role: 'user', content: [{ type: 'audio', mediaId: 'historical-audio' }] },
        { id: input.triggerMessageId, role: 'user', content: [
          { type: 'image', mediaId: 'photo' },
          { type: 'audio', mediaId: 'instrumental' },
          { type: 'video', mediaId: 'movie' },
        ] },
        { id: 'continuation', role: 'user', content: [{ type: 'audio', mediaId: 'later-audio' }] },
      ];

      await engine.startRun({
        ...input,
        audioUnderstanding: range ? { review: 'range', startSeconds: 0, endSeconds: 3 } : undefined,
        videoUnderstanding: { review: range ? 'range' : 'full', ...(range && { startSeconds: 0, endSeconds: 3 }) },
      });

      const request = chatService.executeEvents.firstCall.args[0];
      expect(request.triggerAudioIds).to.deep.equal(range ? [] : ['instrumental']);
      expect(request.triggerVideoIds).to.deep.equal(range ? [] : ['movie']);
      expect(request.rangeRestrictedMediaIds).to.deep.equal(range ? ['instrumental', 'movie'] : undefined);
      expect(request.triggerImageIds).to.deep.equal(['photo']);
    });
  }

  for (const target of ['trigger-photo', 'other-photo']) {
    it(`only forwards the painted selection if its first triggering image is still bound (${target})`, async () => {
      const { input } = workspaceAttachmentFixture();
      input.trimmedMessageHistory = [{ id: input.triggerMessageId, role: 'user', content: [{ type: 'image', mediaId: 'trigger-photo' }] }];
      const imageEditSelection = { maskMediaId: 'saved-mask', maskSourceMediaId: target, model: 'bfl/flux-3.1-image' };
      const start = engine.startRun({ ...input, imageEditSelection });
      if (target === 'trigger-photo') {
        await start;
        expect(chatService.executeEvents.firstCall.args[0].imageEditSelection).to.deep.equal(imageEditSelection);
      } else {
        await expect(start).to.be.rejectedWith('The model provider rejected this request.');
        sinon.assert.notCalled(chatService.executeEvents);
      }
    });
  }

  it('awaits explicit attachment under the execution authority before opening the provider', async () => {
    const { run, input, attach, createSession } = workspaceAttachmentFixture();
    const entered = createDeferred<void>();
    const ready = createDeferred<void>();
    attach.callsFake(async () => {
      entered.resolve();

      await ready.promise;
    });
    const execution = engine.startRun(input);

    await entered.promise;

    sinon.assert.notCalled(chatService.executeEvents);
    sinon.assert.notCalled(createSession);
    ready.resolve();

    await execution;

    expect(run.status).to.equal('completed');
    sinon.assert.calledOnce(attach);
    expect(attach.firstCall.args.slice(0, 4)).to.deep.equal(['owner', 'conversation', run.id, ['retained-workspace']]);
    expect(attach.firstCall.args[4]).to.be.instanceOf(AbortSignal);
    sinon.assert.callOrder(attach, createSession, chatService.executeEvents);
  });

  for (const durable of [true, false])
    for (const mode of ['voice', 'subagentCoordination', 'subagentBudget'] as const)
      it(`consumes the final ${durable ? 'fenced durable' : 'legacy'} ${mode} checkpoint before publishing completion`, async () => {
        const { run, input, createSession } = workspaceAttachmentFixture();

        if (mode === 'voice') input.voice = { sessionId: 'voice', taskId: 'task', contextRevision: 1 };
        else input[mode] = true;

        if (!durable) {
          input.execution = undefined;
          input.executionControl = undefined;
        }

        const authority = durable ? { runId: run.id, ownerId: 'worker' } : undefined;
        const repository = sinon.createStubInstance(RunApprovalRepositoryImpl);
        let checkpoint: RunApprovalCheckpoint | null = null;

        repository.getActiveCheckpointForRun.callsFake(async () => checkpoint);
        repository.getCheckpointById.callsFake(async () => checkpoint);
        repository.markCheckpointConsumedAndClearContinuation.callsFake(async (_id, currentAuthority) => {
          // Durable persistence rejects a missing or stale execution owner.
          if (durable && (currentAuthority?.runId !== authority!.runId || currentAuthority.ownerId !== authority!.ownerId))
            throw new RunExecutionLeaseLostError();

          checkpoint = { ...checkpoint!, status: 'consumed', consumedAt: new Date() };

          return checkpoint;
        });
        const approvals = new DefaultRunApprovalService(configService, repository,
          sinon.createStubInstance(ToolRegistry), contentMediaService);
        const complete = sinon.spy(approvals, 'completeVoiceToolBatch');

        Object.assign(engine, { runApprovalService: approvals });
        chatService.executeEvents.callsFake(() => (async function*(): AsyncGenerator<LLMExecutionEvent> {
          checkpoint = {
            id: 'final-batch',
            runId: run.id,
            approvalRequestId: null,
            kind: mode === 'voice' ? 'voice_context' : 'subagent',
            durableExecution: durable,
            provider: 'chat_completions',
            status: 'executing',
            baseSnapshotRunId: run.id,
            baseMessageCount: 0,
            continuationDelta: [{ role: 'assistant', content: 'Completed provider continuation' }],
            toolCalls: [{
              providerCallId: 'completed-call',
              toolName: 'safe_lookup',
              toolArguments: {},
              toolArgumentsHash: 'hash',
              approvalRequired: false,
              approvalStatus: 'not_required',
              executionStatus: 'succeeded'
            }],
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          yield {
            event: 'message.completed',
            message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] }
          } as LLMExecutionEvent;
        })());

        await engine.startRun(input);

        expect(run.status).to.equal('completed');
        expect((await repository.getCheckpointById('final-batch'))?.status).to.equal('consumed');

        if (durable) sinon.assert.calledOnceWithExactly(complete, run.id, authority);
        else {
          sinon.assert.calledOnceWithExactly(complete, run.id);
          sinon.assert.notCalled(createSession);
        }

        expect(repository.markCheckpointConsumedAndClearContinuation.firstCall.args[1]).to.deep.equal(authority);
        sinon.assert.callOrder(repository.markCheckpointConsumedAndClearContinuation, messageRepository.save);
        const events = runEventBus.publish.getCalls().map(call => call.args[0].type);

        expect(events.filter(type => type === 'run.completed')).to.have.length(1);
        expect(events).not.to.include('run.recovery_required');
        expect(events).not.to.include('run.failed');
      });

  for (const mode of ['tool_wait', 'join'] as const)
    it(`preserves durable ownership and unlimited rounds while parking a subagent ${mode}`, async () => {
      const { run, input, createSession } = workspaceAttachmentFixture();

      input.subagentCoordination = true;
      const authority = { runId: run.id, ownerId: 'worker' };
      const approvals = sinon.createStubInstance(DefaultRunApprovalService);

      approvals.getActiveCheckpointForRun.resolves(null);
      approvals.suspendForSubagents.resolves({ id: 'combined-checkpoint' } as never);
      approvals.suspendForSubagentJoin.resolves({ id: 'combined-checkpoint' } as never);
      const proposed = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Proposed result' }] };
      const subagents = { beginParentFinalization: sinon.stub().resolves({ kind: 'join', childRunIds: ['child'] }), park: sinon.stub().resolves() };

      Object.assign(engine, { runApprovalService: approvals, subagents });
      chatService.executeEvents.returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
        if (mode === 'join') yield { event: 'message.completed', message: proposed } as LLMExecutionEvent;
        else throw new SubagentWaitSuspended(['child']);
      })());

      await engine.startRun(input);

      sinon.assert.calledWith(approvals.getActiveCheckpointForRun, run.id, true, authority);
      sinon.assert.callOrder(approvals.getActiveCheckpointForRun, createSession, chatService.executeEvents);

      if (mode === 'join') sinon.assert.calledOnceWithExactly(approvals.suspendForSubagentJoin, run.id, proposed, authority);
      else sinon.assert.calledOnceWithExactly(approvals.suspendForSubagents, run.id, authority);

      sinon.assert.calledOnceWithMatch(subagents.park, run.id, run.userId, ['child'], mode);
      expect(runRepository.update.getCalls().every(call => call.args[1]?.ownerId === 'worker')).to.equal(true);
      const request = chatService.executeEvents.firstCall.args[0];

      expect(request.execution).to.deep.equal({ durable: true, maxToolCallRounds: null });
      expect(request.executionSession).to.equal(await createSession.firstCall.returnValue);
      expect(request.subagentCoordination).to.equal(true);
      expect(run.statusDetail).to.equal('waiting_for_subagents');
    });

  function teamFixture() {
    const fixture = workspaceAttachmentFixture();
    fixture.input.subagentCoordination = true;
    fixture.input.agentTeam = { version: 1, limits: {
      maxTasks: 32, maxAttempts: 3, maxDependencies: 96, maxNotes: 0, messaging: false
    } };
    const approvals = sinon.createStubInstance(DefaultRunApprovalService);
    approvals.getActiveCheckpointForRun.resolves(null);
    const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);
    coordinator.notifyWaitRegistered.resolves();
    Object.assign(engine, { runApprovalService: approvals, subagents: coordinator });
    return { ...fixture, approvals, coordinator };
  }

  for (const provider of ['openai_responses', SUBAGENT_COMPLETION_PROVIDER]) {
    it(`requires an explicit board review when resuming a rejected team answer via ${provider}`, async () => {
      const { input, approvals, coordinator, createSession } = teamFixture();
      const continuation = provider === SUBAGENT_COMPLETION_PROVIDER
        ? encodeSubagentCompletion({ role: 'assistant', content: [{ type: 'text', text: 'Proposed answer' }] })
        : [{ role: 'assistant', content: 'Prior provider turn' }];
      approvals.getActiveCheckpointForRun.resolves({
        id: 'review',
        kind: 'subagent_join',
        provider,
        toolCalls: [],
        continuationDelta: encodeSubagentJoinObservation({ continuation, observation: 'Review A', childRunIds: [] }),
      } as never);
      createSession.resolves({
        authority: { runId: input.runId, ownerId: 'worker' },
        toolRoundBudget: new ToolRoundBudget(null),
        setInputBoundary: sinon.stub(),
      });
      coordinator.beginParentFinalization.resolves({ kind: 'sealed' });
      coordinator.getJoinObservation.resolves('Prior assignment');

      await engine.startRun(input);

      const request = chatService.executeEvents.firstCall.args[0];
      expect(request.instructions).to.include('team_read').and.include('team_decide');
      expect(JSON.stringify([request.messages, request.instructions])).to.include('Review A');
      sinon.assert.calledOnceWithExactly(coordinator.acknowledgeJoinResults, input.runId, input.userId, []);
    });
  }

  it('records a decision-only continuation with no child or invented tool result and leaves the parent active', async () => {
    const { run, input, approvals, coordinator } = teamFixture();
    const authority = { runId: run.id, ownerId: 'worker' };
    approvals.suspendForSubagentJoin.resolves({ id: 'decision-checkpoint' } as never);
    coordinator.beginParentFinalization.resolves({ kind: 'needs_decision', revision: 4, observation: 'Review A' });

    await engine.startRun(input);

    expect(run.statusDetail).to.equal('waiting_for_subagents');
    sinon.assert.calledOnceWithExactly(approvals.recordSubagentJoinObservation, 'decision-checkpoint', 'Review A', [], authority);
    sinon.assert.calledOnceWithExactly(coordinator.park, run.id, run.userId, [], 'join', 'all', 'decision-checkpoint', authority, 4);
    sinon.assert.callOrder(approvals.recordSubagentJoinObservation, coordinator.park, coordinator.notifyWaitRegistered);
    sinon.assert.notCalled(messageRepository.save);
    expect(runEventBus.publish.getCalls().map(call => call.args[0].type)).not.to.include('message.completed');
  });

  for (const afterAppend of [false, true])
    it(`recovers a sealed team answer without rerunning the provider (already appended=${afterAppend})`, async () => {
      const { run, input, coordinator, attach } = teamFixture();
      coordinator.beginParentFinalization.callsFake(async (_runId, _userId, completion) => {
        coordinator.recoverFinalization.resolves({ kind: 'sealed', completion });
        return { kind: 'sealed', completion };
      });
      if (afterAppend) runEventBus.publish.onFirstCall().rejects(new Error('transport outage'));
      else runEventRepository.append.onFirstCall().rejects(new Error('append outage'));
      await engine.startRun(input);
      expect(run.status).to.equal('running');
      const initial = runEventRepository.append.firstCall.args[0];
      expect(initial.type).to.equal('message.completed');
      if (afterAppend) runEventRepository.list.resolves([initial]);
      await engine.startRun(input);
      expect(run.status).to.equal('completed');
      sinon.assert.calledOnce(chatService.executeEvents);
      sinon.assert.calledOnce(coordinator.beginParentFinalization);
      sinon.assert.calledOnce(messageRepository.save);
      sinon.assert.calledOnce(attach);
      expect(messageRepository.save.firstCall.args[0].content).to.deep.equal(
        coordinator.beginParentFinalization.firstCall.args[2].message.content);
      const publications = runEventRepository.append.getCalls().filter(call => call.args[0].type === 'message.completed');
      expect(publications).to.have.length(afterAppend ? 1 : 2);
      expect(publications.at(-1)!.args[0].id).to.equal(initial.id);
    });

  it('parks a restored workflow child before any provider request when external writes are suspended', async () => {
    const { run, input } = workspaceAttachmentFixture();
    run.origin = 'workflow';
    configService.getOptionalBoolean.withArgs('workflows.suspendExternalWrites').returns(true);
    await engine.startRun(input);
    sinon.assert.notCalled(chatService.executeEvents);
    expect(run.statusDetail).to.equal('waiting_for_recovery');
    expect(run.errorCode).to.equal('workflow_external_writes_suspended');
  });

  it('keeps an uncertain external action fail-closed when durable delegation is enabled', async () => {
    const { run, input, createSession } = workspaceAttachmentFixture();

    input.subagentCoordination = true;
    const approvals = sinon.createStubInstance(DefaultRunApprovalService);

    approvals.getActiveCheckpointForRun.resolves({
      id: 'external',
      durableExecution: true,
      toolCalls: [{ providerCallId: 'external-call', toolName: 'external_action', executionStatus: 'executing' }]
    } as never);
    Object.assign(engine, { runApprovalService: approvals });

    await engine.startRun(input);

    sinon.assert.calledWith(approvals.getActiveCheckpointForRun, run.id, true, { runId: run.id, ownerId: 'worker' });
    sinon.assert.notCalled(createSession);
    sinon.assert.notCalled(chatService.executeEvents);
    expect(run.statusDetail).to.equal('waiting_for_recovery');
  });

  for (const state of ['waiting_for_subagents', 'queued_subagent'] as const)
    it(`settles an explicit expired durable deadline without bypassing ${state} admission`, async () => {
      const { run, input } = workspaceAttachmentFixture();

      run.status = 'running';
      run.statusDetail = state;
      input.subagentCoordination = true;
      input.execution!.deadlineAt = new Date(Date.now() - 1000).toISOString();
      const subagents = { isReadyToResume: sinon.stub().resolves(false), onRunTerminal: sinon.stub().resolves() };

      Object.assign(engine, { subagents });

      await engine.startRun(input);

      sinon.assert.notCalled(chatService.executeEvents);
      sinon.assert.notCalled(subagents.isReadyToResume);
      expect(run.status).to.equal('running');
      expect(run.statusDetail).to.equal(state === 'queued_subagent' ? state : 'waiting_for_budget');
      sinon.assert.notCalled(subagents.onRunTerminal);

      if (state !== 'queued_subagent') expect(run.errorCode).to.equal('execution_deadline_exceeded');
    });

  for (const invalid of ['invalid-deadline', 'future-version'] as const) {
    it(`parks an ${invalid} snapshot for recovery before attachment or provider execution`, async () => {
      const f = workspaceAttachmentFixture();

      if (invalid === 'invalid-deadline') f.input.execution!.deadlineAt = 'not-a-deadline';
      else Object.assign(f.input.execution!, { version: 2 });

      await engine.startRun(f.input);

      expect(f.run.status).to.equal('running');
      expect(f.run.statusDetail).to.equal('waiting_for_recovery');
      sinon.assert.notCalled(f.attach);
      sinon.assert.notCalled(f.createSession);
      sinon.assert.notCalled(chatService.executeEvents);
      sinon.assert.notCalled(f.cleanup);
    });
  }

  for (const code of ['subagent_budget_exhausted', 'subagent_budget_capacity_unknown', 'subagent_budget_pricing_unknown', 'tool_round_limit_exceeded'] as const) {
    it(`parks ${code} without cancelling checkpoints or terminating child work`, async () => {
      const f = workspaceAttachmentFixture();
      const checkpoint: RunApprovalCheckpoint = {
        id: 'retained-batch',
        runId: f.run.id,
        approvalRequestId: null,
        kind: 'execution',
        durableExecution: true,
        provider: 'chat_completions',
        status: 'executing',
        baseSnapshotRunId: f.run.id,
        baseMessageCount: 0,
        continuationDelta: [],
        toolCalls: [{
          providerCallId: 'completed',
          toolName: 'safe_lookup',
          toolArguments: {},
          toolArgumentsHash: 'hash',
          approvalRequired: false,
          approvalStatus: 'not_required',
          executionStatus: 'succeeded',
          output: { text: 'retained result' },
        }],
        createdAt: new Date(),
        updatedAt: new Date()
      };
      const original = structuredClone(checkpoint);
      const approvals = sinon.createStubInstance(DefaultRunApprovalService);

      approvals.getActiveCheckpointForRun.resolves(checkpoint);
      const onRunTerminal = sinon.stub().resolves();

      Object.assign(engine, { runApprovalService: approvals, subagents: { onRunTerminal } });
      chatService.executeEvents.callsFake(() => (async function*(): AsyncGenerator<LLMExecutionEvent> {
        yield await Promise.reject<LLMExecutionEvent>(createAIExecutionFailure(code));
      })());
      await engine.startRun(f.input);

      expect(f.run).to.include({ status: 'running', statusDetail: 'waiting_for_budget', errorCode: code });
      expect(checkpoint).to.deep.equal(original);
      sinon.assert.notCalled(approvals.cancelActiveCheckpoint);
      sinon.assert.notCalled(onRunTerminal);
      sinon.assert.notCalled(f.cleanup);
      const events = runEventBus.publish.getCalls().map(call => call.args[0]);

      expect(events.some(event => event.type === 'run.waiting_for_budget')).to.equal(true);
      expect(events.some(event => event.type === 'run.failed' || event.type === 'run.cancelled')).to.equal(false);
      chatService.executeEvents.resetHistory();
      await engine.startRun(f.input);

      sinon.assert.notCalled(chatService.executeEvents);
    });
  }

  it('honors cancellation racing with a budget pause without publishing a resumable wait', async () => {
    const f = workspaceAttachmentFixture();
    const update = runRepository.update;

    update.callsFake(async value => {
      Object.assign(f.run, value);

      if (value.statusDetail === 'waiting_for_budget') f.run.cancelRequestedAt = new Date();

      return { ...f.run };
    });
    chatService.executeEvents.callsFake(() => (async function*(): AsyncGenerator<LLMExecutionEvent> {
      yield await Promise.reject<LLMExecutionEvent>(createAIExecutionFailure('tool_round_limit_exceeded'));
    })());
    await engine.startRun(f.input);

    expect(f.run.status).to.equal('cancelled');
    const events = runEventBus.publish.getCalls().map(call => call.args[0]);

    expect(events.some(event => event.type === 'run.waiting_for_budget')).to.equal(false);
    expect(events.some(event => event.type === 'run.cancelled')).to.equal(true);
  });

  it('keeps persisted attachment intent recoverable when its old lifecycle lease is busy', async () => {
    const { run, input, attach } = workspaceAttachmentFixture();

    attach.onFirstCall().rejects(new WorkspaceLifecycleBusyError());

    await engine.startRun(input);

    expect(run.status).to.equal('running');
    expect(run.statusDetail).to.equal('waiting_for_workspace');
    sinon.assert.notCalled(chatService.executeEvents);

    await engine.startRun(input);

    expect(run.status).to.equal('completed');
    expect(run.statusDetail).to.be.undefined;
    sinon.assert.calledTwice(attach);
    sinon.assert.calledOnce(chatService.executeEvents);
  });

  it('keeps recovery sequences contiguous when a provider yields a failure', async () => {
    const { input } = workspaceAttachmentFixture();
    input.workspaceIds = [];
    chatService.executeEvents.onFirstCall().callsFake(() => (async function* (): AsyncGenerator<LLMExecutionEvent> {
      yield { type: 'error', event: 'error', error: 'provider request failed' };
    })());

    await expect(engine.startRun(input)).to.be.rejectedWith(createAIExecutionFailure('ai_execution_failed').message);

    const events = runEventRepository.append.getCalls().map(call => call.args[0]);
    expect(events.at(-1)?.type).to.equal('run.failed');
    expect(events.map(event => event.sequence)).to.deep.equal(events.map((_, index) => index + 1));
  });

  it('parks a queued start when a streaming provider translates its local admission exception', async () => {
    const { run, input, createSession } = workspaceAttachmentFixture();
    input.workspaceIds = [];
    let deferred: WorkspaceLifecycleBusyError | undefined;
    createSession.onFirstCall().resolves({ get workspaceAdmissionError() { return deferred; } });
    chatService.executeEvents.onFirstCall().callsFake(() => (async function* (): AsyncGenerator<LLMExecutionEvent> {
      deferred = new WorkspaceLifecycleBusyError();
      yield { type: 'error', event: 'error', error: 'provider request failed' };
    })());

    await engine.startRun(input);
    expect(run.statusDetail).to.equal('waiting_for_workspace');
    expect(run.status).to.equal('running');
    expect(run.errorCode).to.be.undefined;

    createSession.onSecondCall().rejects(new WorkspaceLifecycleBusyError());
    await engine.startRun(input);
    sinon.assert.calledOnce(chatService.executeEvents);
    await engine.startRun(input);
    expect(run.status).to.equal('completed');
    sinon.assert.calledTwice(chatService.executeEvents);
  });

  for (const instructions of ['', 'Keep the original task instructions.']) {
    it('continues a declined workspace start while preserving ' + (instructions ? 'explicit instructions' : 'provider defaults'), async () => {
      const { run, input, createSession } = workspaceAttachmentFixture();
      const notice = 'Workspace start declined for workspace-2. Finish an active workspace.';
      input.workspaceIds = [];
      input.instructions = instructions;
      createSession.resolves({ workspaceAdmissionNotice: notice });
      await engine.startRun(input);
      sinon.assert.calledOnce(chatService.executeEvents);
      expect(chatService.executeEvents.firstCall.args[0].instructions).to.equal(instructions ? instructions + '\n\n' + notice : instructions);
      expect(run.status).to.equal('completed');
    });
  }

  function observedLeaseFixture() {
    const fixture = workspaceAttachmentFixture();
    const lease = new AbortController();
    const observeSkippedAttempt = sinon.stub();
    Object.assign(engine, { traces: { observeSkippedAttempt } });
    fixture.input.executionControl = {
      ownerId: 'worker', abortSignal: lease.signal,
      shouldContinue: () => !lease.signal.aborted, getStopReason: () => lease.signal.aborted ? 'lease_lost' : null,
    };

    return { ...fixture, lease, observeSkippedAttempt };
  }

  it('preserves lease loss before deadline settlement even when the observer throws', async () => {
    const { run, input, lease, observeSkippedAttempt } = observedLeaseFixture();
    input.execution!.deadlineAt = new Date(0).toISOString();
    runEventSequenceGenerator.initialize.callsFake(async () => lease.abort('lease_lost'));
    observeSkippedAttempt.throws(new Error('Telemetry unavailable'));

    await engine.startRun(input);

    sinon.assert.calledOnceWithExactly(observeSkippedAttempt, run.id, 'lease_lost');
    sinon.assert.notCalled(runRepository.update);
    sinon.assert.notCalled(runEventRepository.append);
    sinon.assert.notCalled(chatService.executeEvents);
  });

  for (const boundary of ['before attachment', 'after attachment', 'while streaming', 'at stream end'] as const) {
    it(`attributes lease loss ${boundary} to the attempt without finalizing the Run`, async () => {
      const { run, input, attach, lease, observeSkippedAttempt } = observedLeaseFixture();

      if (boundary === 'before attachment') {
        runRepository.update.callsFake(async value => {
          lease.abort('lease_lost');
          return Object.assign(run, value);
        });
      } else if (boundary === 'after attachment') {
        attach.callsFake(async () => lease.abort('lease_lost'));
      }

      chatService.executeEvents.callsFake(() => (async function*(): AsyncGenerator<LLMExecutionEvent> {
        lease.abort('lease_lost');
        if (boundary === 'while streaming') yield {
          event: 'message.completed', type: 'message.completed',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Late response.' }] },
        };
      })());

      await engine.startRun(input);

      sinon.assert.calledOnceWithExactly(observeSkippedAttempt, run.id, 'lease_lost');
      if (boundary === 'before attachment') sinon.assert.notCalled(attach);
      else sinon.assert.calledOnce(attach);
      if (boundary === 'before attachment' || boundary === 'after attachment') sinon.assert.notCalled(chatService.executeEvents);
      else sinon.assert.calledOnce(chatService.executeEvents);
      expect(run.status).to.equal('running');
      sinon.assert.notCalled(messageRepository.save);
      sinon.assert.notCalled(runEventRepository.append);
    });
  }

  for (const reason of ['cancellation', 'deadline', 'lease loss'] as const) {
    it(`aborts attachment on ${reason} without opening the provider`, async () => {
      const clock = sinon.useFakeTimers();

      try {
        const { run, input, attach, cleanup, lease, observeSkippedAttempt } = observedLeaseFixture();
        const entered = createDeferred<void>();

        if (reason === 'deadline') input.execution!.deadlineAt = new Date(Date.now() + 100).toISOString();

        let cancel!: () => void;
        runCancellationBus.subscribe.callsFake(async (_id, listener) => {
          cancel = listener;

          return () => {};
        });
        attach.callsFake(async (_user, _conversation, _run, _ids, signal) => {
          entered.resolve();

          await new Promise<void>((_resolve, reject) => {
            signal!.addEventListener('abort', () => reject(new Error('Attachment stopped')), { once: true });
          });
        });
        const execution = engine.startRun(input);

        await entered.promise;

        if (reason === 'cancellation') {
          run.cancelRequestedAt = new Date();
          cancel();
        }

        if (reason === 'lease loss') lease.abort('lease_lost');

        if (reason === 'deadline') await clock.tickAsync(101);

        await execution;

        sinon.assert.notCalled(chatService.executeEvents);
        expect(attach.firstCall.args[4]?.aborted).to.equal(true);
        expect(run.status).to.equal(reason === 'cancellation' ? 'cancelled' : 'running');

        if (reason === 'lease loss') sinon.assert.calledOnceWithExactly(observeSkippedAttempt, run.id, 'lease_lost');
        else sinon.assert.notCalled(observeSkippedAttempt);

        if (reason === 'deadline') expect(run.statusDetail).to.equal('waiting_for_budget');

        if (reason === 'cancellation') sinon.assert.called(cleanup);
        else sinon.assert.notCalled(cleanup);
      } finally {
        clock.restore();
      }
    });
  }

  it('lets only the processing lease winner attach when initial and recovery dispatch overlap', async () => {
    const { input, attach } = workspaceAttachmentFixture();
    const entered = createDeferred<void>();
    const ready = createDeferred<void>();
    const released = createDeferred<void>();
    attach.callsFake(async () => {
      entered.resolve();

      await ready.promise;
    });
    let leaseOwner: string | undefined;
    const orchestration = new InMemoryRunOrchestrator(engine, loggerService, {
      getLeaseDurationMs: () => 30_000,
      async tryAcquire(_id, owner) {
        if (leaseOwner) return false;

        leaseOwner = owner;

        return true;
      },
      async renew(_id, owner) {
        return leaseOwner === owner;
      },
      async release(_id, owner) {
        if (leaseOwner === owner) leaseOwner = undefined;

        released.resolve();
      },
    });

    await orchestration.dispatchRun(input, { dispatchClass: 'interactive' });
    await entered.promise;
    await orchestration.dispatchRun(input, { dispatchClass: 'recovery' });
    await new Promise<void>(resolve => setImmediate(resolve));

    sinon.assert.calledOnce(attach);
    sinon.assert.notCalled(chatService.executeEvents);
    ready.resolve();

    await released.promise;

    sinon.assert.calledOnce(chatService.executeEvents);
  });

  for (const statusDetail of ['waiting_for_approval', 'waiting_for_recovery'] as const) {
    it(`expires a durable Run parked for ${statusDetail} without invoking the provider`, async () => {
      const run: Run = {
        id: 'deadline-run',
        userId: 'user-1',
        conversationId: 'conversation-1',
        triggerMessageId: 'input',
        status: 'running',
        statusDetail,
        engineType: 'native',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      runRepository.getById.resolves(run);
      runRepository.update.callsFake(async value => value);
      const approvals = sinon.createStubInstance(DefaultRunApprovalService);

      Object.assign(engine, { runApprovalService: approvals });

      await engine.startRun({
        runId: run.id,
        userId: run.userId,
        conversationId: run.conversationId,
        triggerMessageId: 'input',
        model: 'fixture',
        instructions: '',
        trimmedMessageHistory: [],
        execution: { durable: true, maxToolCallRounds: null, deadlineAt: new Date(Date.now() - 1).toISOString() },
        executionControl: { ownerId: 'owner', shouldContinue: () => true, getStopReason: () => null },
      });

      sinon.assert.notCalled(chatService.executeEvents);
      sinon.assert.notCalled(approvals.cancelActiveCheckpoint);
      expect(runRepository.update.lastCall.args[0]).to.include({ status: 'running', statusDetail: 'waiting_for_budget', errorCode: 'execution_deadline_exceeded' });
      expect(runRepository.update.lastCall.args[0].completedAt).not.to.be.instanceOf(Date);
    });
  }

  for (const [uncertain, error, code] of [
    [true, new RunRecoveryRequiredError(), 'run_recovery_required'],
    [false, new RunRecoveryRequiredError(), 'run_recovery_required'],
    [false, new RunRecoveryRequiredError('workspace_command_unresolved'), 'workspace_command_recovery_required'],
    [false, new RunContextManagementError('continuation_unavailable'), 'run_continuation_unavailable'],
    [false, { code: 'context_management_failed', message: 'secret provider body' }, 'context_management_failed'],
  ] as const) {
    it(`parks durable recovery ${uncertain ? 'before an uncertain action can be replayed' : `after ${code}`} with a safe explanation`, async () => {
      const run: Run = {
        id: 'durable-run',
        userId: 'user-1',
        conversationId: 'conversation-1',
        triggerMessageId: 'input',
        status: 'queued',
        engineType: 'native',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      runRepository.getById.resolves(run);
      runRepository.update.callsFake(async value => {
        Object.assign(run, value);

        return run;
      });
      const approvals = sinon.createStubInstance(DefaultRunApprovalService);

      approvals.getActiveCheckpointForRun.resolves(uncertain ? {
        id: 'batch',
        durableExecution: true,
        toolCalls: [{ executionStatus: 'executing' }],
      } as never : null);
      const create = sinon.stub().resolves({
        authority: { runId: run.id, ownerId: 'owner' },
        toolRoundBudget: new ToolRoundBudget(null),
      });

      Object.assign(engine, { runApprovalService: approvals, executionSessions: { create } });
      chatService.executeEvents.returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
        yield await Promise.reject<LLMExecutionEvent>(error);
      })());

      await engine.startRun({
        runId: run.id,
        userId: run.userId,
        conversationId: run.conversationId,
        triggerMessageId: 'input',
        model: 'fixture',
        instructions: '',
        trimmedMessageHistory: [],
        execution: { durable: true, maxToolCallRounds: null },
        executionControl: { ownerId: 'owner', shouldContinue: () => true, getStopReason: () => null },
      });

      expect(run.status).to.equal('running');
      expect(run.statusDetail).to.equal('waiting_for_recovery');
      expect(run.errorCode).to.equal(code);
      expect(run.errorMessage).not.to.contain('secret provider body');

      if (uncertain) sinon.assert.notCalled(chatService.executeEvents);

      expect(runEventBus.publish.getCalls().some(call => call.args[0].type === 'run.recovery_required')).to.equal(true);
      expect(runEventBus.publish.getCalls().some(call => call.args[0].type === 'run.failed')).to.equal(false);
      const event = runEventBus.publish.getCalls().find(call => call.args[0].type === 'run.recovery_required')!.args[0];

      expect(event.payload).to.deep.equal({ runId: run.id, code, error: run.errorMessage, retryable: false });
      sinon.assert.notCalled(messageRepository.save);
    });
  }

  for (const voice of [undefined, {
    sessionId: 'voice-session',
    taskId: 'voice-task',
    contextRevision: 2
  }])
    for (const status of ['queued', 'running'] as const)
      it(`persists cancelled invocation before ${status} Run terminal publication with ${voice ? 'voice' : 'text'} provenance`, async () => {
        const run: Run = {
          id: 'run-1',
          userId: 'user-1',
          conversationId: 'conversation-1',
          triggerMessageId: 'input',
          engineType: 'native',
          status,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...(status === 'running' ? { cancelRequestedAt: new Date() } : {})
        };

        runRepository.getById.resolves(run);
        runRepository.update.callsFake(async value => value);
        messageRepository.getMessage.resolves(null);

        if (voice)
          executionSnapshots.getByRunId.resolves({ runId: run.id, input: { voice } } as never);

        const approval = sinon.createStubInstance(DefaultRunApprovalService);
        const item = {
          type: 'tool_invocation' as const,
          toolInvocationId: 'invocation',
          contentItemId: 'tool-content',
          toolId: 'calculator',
          functionName: 'calculator',
          status: 'requires_approval' as 'requires_approval' | 'cancelled'
        };

        approval.cancelActiveCheckpoint.callsFake(async () => {
          item.status = 'cancelled';
        });
        Object.assign(engine, { runApprovalService: approval });
        runRecoverySnapshotService.getSnapshot.callsFake(async () => ({
          runId: run.id,
          conversationId: run.conversationId,
          status: run.status,
          latestSequence: 0,
          partialMessage: {
            contentItems: [{
              ...item
            }]
          },
          resultMessageId: null,
          errorMessage: null
        }));

        if (status === 'queued')
          await engine.cancelRun(run.id);
        else await engine.startRun({
          runId: run.id,
          userId: run.userId,
          conversationId: run.conversationId,
          triggerMessageId: 'input',
          model: 'test/model',
          instructions: 'Test',
          trimmedMessageHistory: []
        });

        sinon.assert.callOrder(approval.cancelActiveCheckpoint, messageRepository.save, runRepository.update);
        expect(messageRepository.save.firstCall.args[0].content[0]).to.include({ toolInvocationId: 'invocation', status: 'cancelled' });

        const terminal = runEventBus.publish.getCalls().map(call => call.args[0]).find(event => event.type === 'run.cancelled');

        expect((terminal?.payload as { resultMessageId?: string } | undefined)?.resultMessageId).to.equal(messageRepository.save.firstCall.args[0].id);
        sinon.assert.notCalled(chatService.executeEvents);
      });

  for (const status of ["completed", "failed"] as const) {
    for (const voice of [undefined, { sessionId: 'voice-session', taskId: 'voice-task', contextRevision: 4 }])
      it(`reconciles an externally published ${status} invocation with ${voice ? 'voice task' : 'ordinary'} provenance before persistence and SSE`, async () => {
        const run: Run = {
          id: "run-1",
          conversationId: "conversation-1",
          triggerMessageId: "message-1",
          userId: "user-1",
          status: "queued",
          engineType: "native",
          createdAt: new Date(),
          updatedAt: new Date(),
        };

        runRepository.getById.resolves(run);
        runRepository.update.callsFake(async value => value);
        messageRepository.getMessage.resolves(null);
        const invocation: ToolInvocation = {
          id: "invocation-1",
          runId: run.id,
          contentItemId: "original-tool-row",
          toolId: "acceptance",
          functionName: "delayed",
          status,
          displayArguments: { value: { key: "original" } },
          displayResult: { value: { ok: status === "completed", mediaId: "media-1" } },
          providerRefs: [{ provider: "chat_completions", providerToolCallId: "provider-call-1" }],
          createdAt: new Date(),
          updatedAt: new Date(),
        };

        if (!voice) restoreLegacyCheckpoint(run.id);

        toolInvocationRepository.getByRunId.resolves([invocation]);
        const approved = { ...toToolInvocationContentItem(invocation), status: "approved" as const };

        delete approved.displayResult;
        chatService.executeEvents.returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
          yield { event: "message.tool_invocation.updated", toolInvocation: approved };
          yield {
            event: "message.completed",
            message: {
              role: "assistant",
              conversationId: run.conversationId,
              content: [approved, { type: "text", text: "Finished." }, { type: "image", mediaId: "media-1" }]
            }
          };
        })());
        runEventSequenceGenerator.next.callsFake(async () => runEventSequenceGenerator.next.callCount);

        await engine.startRun({
          runId: run.id,
          userId: run.userId,
          conversationId: run.conversationId,
          triggerMessageId: run.triggerMessageId,
          model: "groq/model-1",
          instructions: "Be helpful",
          trimmedMessageHistory: [],
          voice
        });

        const saved = messageRepository.save.getCalls().map(call => call.args[0]).find(message => message.role === "assistant");
        const completion = runEventBus.publish.getCalls().map(call => call.args[0]).find(event => event.type === "message.completed");
        const payload = completion?.payload as { message: { content: ContentItem[] } } | undefined;
        const expectedVoice = voice ? { ...voice, kind: 'task_result' } : undefined;

        expect(saved?.voice).to.deep.equal(expectedVoice);
        expect((completion?.payload as { voice?: unknown; message?: { voice?: unknown } })?.voice).to.deep.equal(expectedVoice);
        expect((completion?.payload as { message?: { voice?: unknown } })?.message?.voice).to.deep.equal(expectedVoice);

        for (const content of [saved?.content, payload?.message.content]) {
          expect(content).to.be.an("array");

          const items = content as ContentItem[];

          expect(items.filter(item => item.type === "tool_invocation")).to.deep.equal([toToolInvocationContentItem(invocation)]);
          expect(items[0]).to.deep.equal(toToolInvocationContentItem(invocation));
          expect(items).to.deep.include({ type: "image", mediaId: "media-1" });
          expect(items.some(item => item.type === "text" && item.text === "Finished.")).to.equal(true);
        }

        sinon.assert.calledOnceWithExactly(toolInvocationRepository.getByRunId, run.id);
      });
  }

  for (const status of ['started', 'completed'] as const)
    it(`refuses prompt replay after a voice worker loses a ${status} operation`, async () => {
      const run: Run = {
        id: 'run-1',
        conversationId: 'conversation-1',
        triggerMessageId: 'message-1',
        userId: 'user-1',
        status: 'running',
        engineType: 'native',
        createdAt: new Date(),
        updatedAt: new Date()
      };

      runRepository.getById.resolves(run);
      runRepository.update.callsFake(async value => value);
      runEventSequenceGenerator.next.resolves(1);
      toolInvocationRepository.getByRunId.resolves([
        {
          id: 'invocation',
          runId: run.id,
          toolId: 'fixture',
          functionName: 'lookup',
          status,
          createdAt: new Date(),
          updatedAt: new Date()
        }
      ]);

      await expect(engine.startRun({
        runId: run.id,
        userId: run.userId,
        conversationId: run.conversationId,
        triggerMessageId: run.triggerMessageId!,
        model: 'test/model',
        instructions: 'Test',
        trimmedMessageHistory: [],
        voice: { sessionId: 'session', taskId: 'task', contextRevision: 1 }
      })).to.be.rejectedWith('Review the saved task');

      sinon.assert.notCalled(chatService.executeEvents);
      expect(run.status).to.equal('failed');
      expect(run.errorCode).to.equal('voice_operation_recovery_required');
      expect(run.errorRetryable).to.equal(false);
    });

  it('restores cancellation sequence after a parked approval loses its in-memory allocator', async () => {
    const clock = sinon.useFakeTimers();

    try {
      const sequence = new InMemoryRunEventSequenceGenerator();

      runEventSequenceGenerator.initialize.callsFake((id, initial) => sequence.initialize(id, initial));
      runEventSequenceGenerator.next.callsFake(id => sequence.next(id));
      runEventSequenceGenerator.clear.callsFake(id => sequence.clear(id));
      const run: Run = {
        id: 'run-1',
        conversationId: 'conversation-1',
        userId: 'user-1',
        triggerMessageId: 'input',
        status: 'running',
        statusDetail: 'waiting_for_approval',
        engineType: 'native',
        createdAt: new Date(),
        updatedAt: new Date()
      };

      runRepository.getById.resolves(run);
      runRepository.update.callsFake(async value => value);
      runEventRepository.list.resolves([
        {
          id: 'approval',
          runId: run.id,
          sequence: 7,
          type: 'approval.required',
          payload: {},
          createdAt: new Date()
        }
      ]);

      await engine.cancelRun(run.id);
      await clock.tickAsync(2_100);

      const cancelled = runEventRepository.append.getCalls().map(call => call.args[0])
        .filter(event => event.type === 'run.cancel_requested' || event.type === 'run.cancelled');

      expect(cancelled.map(event => event.sequence)).to.deep.equal([8, 9]);
      expect(run.status).to.equal('cancelled');
    } finally {
      clock.restore();
    }
  });

  it("appends published Workspace artifacts to the canonical completed message", async () => {
    const run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any;

    runRepository.getById.callsFake(async () => runRepository.getById.callCount === 1
      ? run
      : { ...run, status: "running" } as any);
    runRepository.update.callsFake(async value => value);
    messageRepository.getMessage.resolves(null);
    runArtifactAttachmentProvider.getPublishedAttachments.resolves([{ type: 'file', mediaId: 'media-1' }]);
    chatService.executeEvents.returns((async function*() {
      yield {
        event: "message.completed",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Your project is ready." }],
          conversationId: "conversation-1",
        },
      };
    })() as any);
    runEventSequenceGenerator.next.callsFake(async () => runEventSequenceGenerator.next.callCount);

    await engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      model: "gpt-4.1",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });

    const savedAssistant = messageRepository.save.getCalls()
      .map(call => call.args[0])
      .find(message => message.role === 'assistant');

    expect(savedAssistant?.content).to.deep.include({ type: 'file', mediaId: 'media-1' });

    const completion = runEventBus.publish.getCalls().map(call => call.args[0])
      .find(event => event.type === 'message.completed');
    const completionPayload = completion?.payload as { message: { content: unknown[] } } | undefined;

    expect(completionPayload?.message.content).to.deep.include({ type: 'file', mediaId: 'media-1' });
  });

  it("publishes delta events before durable append completes", async () => {
    const appendDeferred = createDeferred<void>();
    const firstDeltaPublished = createDeferred<void>();
    const run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;

    runRepository.getById.callsFake(async () => {
      if (runRepository.getById.callCount === 1) {
        return run;
      }

      return {
        ...run,
        status: "running",
        updatedAt: new Date("2026-03-23T00:00:01Z"),
      } as any;
    });
    runRepository.update.callsFake(async (value) => value);
    runEventRepository.appendMany.onFirstCall().returns(appendDeferred.promise);
    runEventBus.publish.callsFake(async (event: any) => {
      if (event.type === "message.delta") {
        firstDeltaPublished.resolve();
      }
    });
    chatService.executeEvents.returns(
      (async function*() {
        yield { event: "message.delta", delta: "hel" };
        yield {
          event: "message.completed",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "hello" }],
            conversationId: "conversation-1",
          },
        };
      })() as any,
    );
    messageRepository.getMessage.resolves(null);
    runEventSequenceGenerator.next.onCall(0).resolves(1);
    runEventSequenceGenerator.next.onCall(1).resolves(2);
    runEventSequenceGenerator.next.onCall(2).resolves(3);

    const startPromise = engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      model: "gpt-4.1",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });

    await firstDeltaPublished.promise;

    sinon.assert.calledOnce(runLiveEventBuffer.add);
    sinon.assert.calledOnce(runEventBus.publish);
    expect((runEventBus.publish.getCall(0).args[0] as any).type).to.equal("message.delta");

    appendDeferred.resolve();

    await startPromise;

    sinon.assert.called(runLiveEventBuffer.acknowledgePersisted);
    sinon.assert.calledWith(
      metricsService.recordHistogram,
      "run_event_live_publish_to_durable_append_ms",
      sinon.match.number,
      sinon.match({
        event_type: "message.delta",
        engine_type: "native",
        delivery_lane: "speculative_live",
      }),
    );
  });

  it("publishes committed message and run completion after durability catches up without waiting for projection updates", async () => {
    const appendDeferred = createDeferred<void>();
    const projectionDeferred = createDeferred<void>();
    const firstDeltaPublished = createDeferred<void>();
    const messageCompletedPublished = createDeferred<void>();
    const runCompletedPublished = createDeferred<void>();
    const run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;

    runRepository.getById.callsFake(async () => {
      if (runRepository.getById.callCount === 1) {
        return run;
      }

      return {
        ...run,
        status: "running",
        updatedAt: new Date("2026-03-23T00:00:01Z"),
      } as any;
    });
    runRepository.update.callsFake(async (value) => value);
    runEventRepository.appendMany.onFirstCall().returns(appendDeferred.promise);
    runRecoveryProjectionService.applyEvent.onFirstCall().returns(projectionDeferred.promise);
    runRecoveryProjectionService.applyEvent.onSecondCall().resolves();
    runRecoveryProjectionService.applyEvent.onThirdCall().resolves();
    runEventBus.publish.callsFake(async (event: any) => {
      if (event.type === "message.delta") {
        firstDeltaPublished.resolve();
      }

      if (event.type === "message.completed") {
        messageCompletedPublished.resolve();
      }

      if (event.type === "run.completed") {
        runCompletedPublished.resolve();
      }
    });
    chatService.executeEvents.returns(
      (async function*() {
        yield { event: "message.delta", delta: "hel" };
        yield {
          event: "message.completed",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "hello" }],
            conversationId: "conversation-1",
          },
        };
      })() as any,
    );
    messageRepository.getMessage.resolves(null);
    messageRepository.save.callsFake(async (message) => message);
    runEventSequenceGenerator.next.onCall(0).resolves(1);
    runEventSequenceGenerator.next.onCall(1).resolves(2);
    runEventSequenceGenerator.next.onCall(2).resolves(3);

    const startPromise = engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      model: "gpt-4.1",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });

    await firstDeltaPublished.promise;

    expect(
      (runEventBus.publish.getCalls().map((call) => call.args[0]?.type) as string[]).includes("message.completed"),
    ).to.equal(false);

    appendDeferred.resolve();

    await messageCompletedPublished.promise;

    expect(
      (runEventBus.publish.getCalls().map((call) => call.args[0]?.type) as string[]).includes("message.completed"),
    ).to.equal(true);

    const messageCompletedEvent = runEventBus.publish
      .getCalls()
      .map((call) => call.args[0] as any)
      .find((event) => event?.type === "message.completed");

    expect(messageCompletedEvent?.payload?.message?.id).to.be.a("string");
    expect(messageCompletedEvent.payload.message.id).to.not.equal("");
    expect(runLiveEventBuffer.add.callCount).to.equal(1);
    expect((runLiveEventBuffer.add.getCall(0).args[0] as any).type).to.equal("message.delta");
    sinon.assert.calledOnce(runRecoveryProjectionService.applyEvent);

    await runCompletedPublished.promise;

    expect(
      (runEventBus.publish.getCalls().map((call) => call.args[0]?.type) as string[]).includes("run.completed"),
    ).to.equal(true);

    const runCompletedEvent = runEventBus.publish
      .getCalls()
      .map((call) => call.args[0] as any)
      .find((event) => event?.type === "run.completed");

    expect(runCompletedEvent?.payload?.resultMessageId).to.equal(messageCompletedEvent.payload.message.id);
    sinon.assert.calledOnce(runRecoveryProjectionService.applyEvent);

    projectionDeferred.resolve();

    await startPromise;
  });

  it("batches a streamed delta backlog before publishing durable completion", async () => {
    const firstBatchDeferred = createDeferred<void>();
    const completionPublished = createDeferred<void>();
    const run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;

    runRepository.getById.callsFake(async () => (
      runRepository.getById.callCount === 1
        ? run
        : { ...run, status: "running", updatedAt: new Date("2026-03-23T00:00:01Z") }
    ) as any);
    runRepository.update.callsFake(async (value) => value);
    runEventRepository.appendMany.onFirstCall().returns(firstBatchDeferred.promise);
    runEventBus.publish.callsFake(async (event: any) => {
      if (event.type === "message.completed") {
        completionPublished.resolve();
      }
    });
    chatService.executeEvents.returns(
      (async function*() {
        for (let index = 0; index < 250; index += 1) {
          yield { event: "message.delta", delta: "x" };
        }

        yield {
          event: "message.completed",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "x".repeat(250) }],
            conversationId: "conversation-1",
          },
        };
      })() as any,
    );
    messageRepository.getMessage.resolves(null);
    messageRepository.save.callsFake(async (message) => message);
    runEventSequenceGenerator.next.callsFake(async () => runEventSequenceGenerator.next.callCount);

    const startPromise = engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      model: "gpt-4.1",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(runEventBus.publish.getCalls().filter((call) => call.args[0]?.type === "message.delta")).to.have.length(250);
    expect(runEventBus.publish.getCalls().some((call) => call.args[0]?.type === "message.completed")).to.equal(false);

    firstBatchDeferred.resolve();

    await completionPublished.promise;
    await startPromise;

    const persistedDeltaEvents = runEventRepository.appendMany.getCalls()
      .flatMap((call) => call.args[0] as RunEvent[]);

    expect(persistedDeltaEvents).to.have.length(250);
    expect(runEventRepository.appendMany.callCount).to.be.lessThan(6);
    expect(runEventRepository.appendMany.getCalls().every((call) => call.args[0].length <= 100)).to.equal(true);
    expect(persistedDeltaEvents.map((event) => event.sequence)).to.deep.equal(
      Array.from({ length: 250 }, (_, index) => index + 1),
    );
  });

  it("sanitizes deferred batch persistence failures without publishing completion", async () => {
    const run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;

    runRepository.getById.callsFake(async () => (
      runRepository.getById.callCount === 1
        ? run
        : { ...run, status: "running", updatedAt: new Date("2026-03-23T00:00:01Z") }
    ) as any);
    runRepository.update.callsFake(async (value) => value);
    runEventRepository.appendMany.rejects(new Error('insert failed for "private generated output"'));
    chatService.executeEvents.returns(
      (async function*() {
        yield { event: "message.delta", delta: "private generated output" };
        yield {
          event: "message.completed",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "private generated output" }],
            conversationId: "conversation-1",
          },
        };
      })() as any,
    );
    runEventSequenceGenerator.next.callsFake(async () => runEventSequenceGenerator.next.callCount);

    let rejection: unknown;

    try {
      await engine.startRun({
        runId: "run-1",
        userId: "user-1",
        conversationId: "conversation-1",
        triggerMessageId: "message-1",
        model: "gpt-4.1",
        instructions: "Be helpful",
        trimmedMessageHistory: [],
      });
    } catch (error) {
      rejection = error;
    }

    expect(rejection).to.be.instanceOf(Error);
    expect((rejection as Error).message).to.equal(
      "GAIA could not complete this response. Please try again.",
    );
    expect((rejection as { code?: string }).code).to.equal("ai_execution_failed");
    expect(JSON.stringify(rejection)).not.to.contain("private generated output");

    expect(runEventBus.publish.getCalls().some((call) => call.args[0]?.type === "message.completed")).to.equal(false);
    expect(JSON.stringify(loggerService.error.getCalls().map((call) => call.args))).to.not.include("private generated output");

    const durableState = engine as unknown as {
      durableAppendQueues: Map<string, unknown>;
      durableAppendFailures: Map<string, unknown>;
    };

    expect(durableState.durableAppendQueues.has("run-1")).to.equal(false);
    expect(durableState.durableAppendFailures.has("run-1")).to.equal(false);
  });

  it("reuses an already persisted deterministic result message and completes idempotently", async () => {
    const baseRun = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      statusDetail: "queued_backpressure",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;

    let getByIdCall = 0;

    runRepository.getById.callsFake(async () => {
      getByIdCall += 1;

      if (getByIdCall === 1) {
        return baseRun;
      }

      return {
        ...baseRun,
        status: "running",
        updatedAt: new Date("2026-03-23T00:00:01Z"),
      } as any;
    });
    runRepository.update.callsFake(async (run) => run);
    messageRepository.getMessage.resolves({
      id: "deterministic-message-id",
      role: "assistant",
      content: [{ type: "text", text: "Hello" }],
      conversationId: "conversation-1",
    } as any);
    chatService.executeEvents.returns(
      (async function*() {
        yield {
          event: "message.completed",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Hello" }],
            conversationId: "conversation-1",
          },
        };
      })() as any,
    );
    runEventSequenceGenerator.next.onFirstCall().resolves(1);

    await engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      conversationSnapshot: {
        id: "conversation-1",
        userId: "user-1",
        title: "Conversation",
        model: "gpt-4.1",
        createdAt: new Date("2026-03-23T00:00:00Z"),
      } as any,
      triggerMessageId: "message-1",
      model: "gpt-4.1",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });

    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.calledOnce(conversationActivityService.recordMessageActivity);
    sinon.assert.calledWithMatch(
      conversationActivityService.recordMessageActivity,
      sinon.match.has("id", "deterministic-message-id"),
      "assistant_message",
      sinon.match({
        userId: "user-1",
        conversation: sinon.match.has("id", "conversation-1"),
      }),
    );
    expect(conversationActivityService.recordMessageActivity.getCall(0).args[2]).to.not.have.property("lastReadMessageSequence");
    sinon.assert.calledTwice(runRepository.update);

    const runningRun = runRepository.update.getCall(0).args[0] as any;

    expect(runningRun.status).to.equal("running");
    expect(runningRun.statusDetail).to.be.undefined;

    const completedRun = runRepository.update.getCall(1).args[0] as any;

    expect(completedRun.status).to.equal("completed");
    expect(completedRun.statusDetail).to.be.undefined;
    expect(completedRun.resultMessageId).to.equal("deterministic-message-id");
    sinon.assert.calledTwice(runEventRepository.append);
    sinon.assert.calledWith(metricsService.incrementCounter, "runs_completed_total", 1, sinon.match.object);
  });

  it("does not project assistant run completion as already read when reusing conversation context", async () => {
    const run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;

    runRepository.getById.callsFake(async () => {
      if (runRepository.getById.callCount === 1) {
        return run;
      }

      return {
        ...run,
        status: "running",
        updatedAt: new Date("2026-03-23T00:00:01Z"),
      } as any;
    });
    runRepository.update.callsFake(async (value) => value);
    messageRepository.getMessage.resolves(null);
    messageRepository.save.callsFake(async (message) => ({
      ...message,
      id: "deterministic-message-id",
      sequence: 7,
    } as any));
    chatService.executeEvents.returns(
      (async function*() {
        yield {
          event: "message.completed",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Hello" }],
            conversationId: "conversation-1",
          },
        };
      })() as any,
    );
    runEventSequenceGenerator.next.onFirstCall().resolves(1);
    runEventSequenceGenerator.next.onSecondCall().resolves(2);

    await engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      conversationSnapshot: {
        id: "conversation-1",
        userId: "user-1",
        title: "Conversation",
        model: "gpt-4.1",
        createdAt: new Date("2026-03-23T00:00:00Z"),
      } as any,
      triggerMessageId: "message-1",
      model: "gpt-4.1",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });

    sinon.assert.calledOnce(conversationActivityService.recordMessageActivity);

    const activityOptions = conversationActivityService.recordMessageActivity.getCall(0).args[2] as any;

    expect(activityOptions.userId).to.equal("user-1");
    expect(activityOptions.conversation?.id).to.equal("conversation-1");
    expect(activityOptions).to.not.have.property("lastReadMessageSequence");
  });

  it("persists intermediate messages without using them as the final run result", async () => {
    const run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async (value) => value);
    messageRepository.getMessage.resolves(null);
    messageRepository.save.callsFake(async (message) => message);
    chatService.executeEvents.returns(
      (async function*() {
        yield {
          event: "message.intermediate.completed",
          type: "message.intermediate.completed",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "I need to check that." }],
          },
        } as any;
        yield {
          event: "message.completed",
          type: "message.completed",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "The answer is 42." }],
          },
        } as any;
      })() as any,
    );
    runEventSequenceGenerator.next.onCall(0).resolves(1);
    runEventSequenceGenerator.next.onCall(1).resolves(2);
    runEventSequenceGenerator.next.onCall(2).resolves(3);

    await engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      conversationSnapshot: {
        id: "conversation-1",
        userId: "user-1",
        title: "Conversation",
        model: "gpt-4.1",
        createdAt: new Date("2026-03-23T00:00:00Z"),
      } as any,
      triggerMessageId: "message-1",
      model: "gpt-4.1",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });

    sinon.assert.calledOnce(messageRepository.save);

    const finalMessage = messageRepository.save.getCall(0).args[0] as any;

    expect(finalMessage.content).to.deep.equal([
      { type: "intermediate_text", text: "I need to check that." },
      { type: "text", contentItemId: "gaia_text_1", text: "The answer is 42." },
    ]);

    const completedRun = runRepository.update.getCall(1).args[0] as any;

    expect(completedRun.status).to.equal("completed");
    expect(completedRun.resultMessageId).to.equal(finalMessage.id);

    const publishedTypes = runEventBus.publish.getCalls().map((call) => call.args[0]?.type);

    expect(publishedTypes).to.include("message.intermediate.completed");
    expect(publishedTypes).to.include("message.completed");
    expect(publishedTypes).to.include("run.completed");
  });

  it("reclassifies streamed pre-tool text before publishing an approval request", async () => {
    const run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async (value) => value);
    chatService.executeEvents.returns(
      (async function*() {
        yield {
          event: "message.delta",
          type: "message.delta",
          contentItemId: "gaia_text_1",
          delta: "Got it - I will use random values.",
        };
        yield {
          event: "tool_call",
          type: "tool_call",
          tool_name: "approval_required_calculator",
        };
        yield {
          event: "approval.required",
          type: "approval.required",
          approvalRequestId: "approval-1",
          checkpointId: "checkpoint-1",
          summary: "Approve calculator",
          gatedToolCalls: [
            {
              providerCallId: "tool-call-1",
              toolName: "approval_required_calculator",
              summary: "Approve calculator",
            }
          ],
        };
      })() as any,
    );
    runEventSequenceGenerator.next.onCall(0).resolves(1);
    runEventSequenceGenerator.next.onCall(1).resolves(2);
    runEventSequenceGenerator.next.onCall(2).resolves(3);
    runEventSequenceGenerator.next.onCall(3).resolves(4);

    await engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      model: "claude-sonnet-5",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });

    const publishedEvents = runEventBus.publish.getCalls().map((call) => call.args[0] as RunEvent);

    expect(publishedEvents.map((event) => event.type)).to.deep.equal([
      "message.delta",
      "message.intermediate.completed",
      "tool_call",
      "approval.required",
    ]);
    expect(publishedEvents[1].payload).to.deep.equal({
      event: "message.intermediate.completed",
      type: "message.intermediate.completed",
      message: {
        role: "assistant",
        conversationId: "conversation-1",
        content: [
          {
            type: "intermediate_text",
            contentItemId: "gaia_text_1",
            text: "Got it - I will use random values.",
          }
        ],
      },
    });
    expect(publishedEvents.map((event) => event.sequence)).to.deep.equal([1, 2, 3, 4]);
    sinon.assert.calledOnce(toolApprovalNotificationService.notifyApprovalRequired);
    sinon.assert.calledWithMatch(runRepository.update, {
      status: "running",
      statusDetail: "waiting_for_approval",
    });
  });

  it("does not duplicate provider-native intermediate content before an approval request", async () => {
    const run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async (value) => value);
    chatService.executeEvents.returns(
      (async function*() {
        yield {
          event: "message.intermediate.delta",
          type: "message.intermediate.delta",
          contentItemId: "commentary-1",
          delta: "I will check that now.",
        };
        yield {
          event: "message.intermediate.completed",
          type: "message.intermediate.completed",
          message: {
            role: "assistant",
            content: [
              {
                type: "intermediate_text",
                contentItemId: "commentary-1",
                text: "I will check that now.",
              }
            ],
          },
        } as any;
        yield {
          event: "tool_call",
          type: "tool_call",
          tool_name: "approval_required_calculator",
        };
        yield {
          event: "approval.required",
          type: "approval.required",
          approvalRequestId: "approval-1",
          checkpointId: "checkpoint-1",
          summary: "Approve calculator",
          gatedToolCalls: [
            {
              providerCallId: "tool-call-1",
              toolName: "approval_required_calculator",
              summary: "Approve calculator",
            }
          ],
        };
      })() as any,
    );
    runEventSequenceGenerator.next.onCall(0).resolves(1);
    runEventSequenceGenerator.next.onCall(1).resolves(2);
    runEventSequenceGenerator.next.onCall(2).resolves(3);
    runEventSequenceGenerator.next.onCall(3).resolves(4);

    await engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      model: "gpt-5.6-sol",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });

    const publishedEvents = runEventBus.publish.getCalls().map((call) => call.args[0] as RunEvent);

    expect(publishedEvents.map((event) => event.type)).to.deep.equal([
      "message.intermediate.delta",
      "message.intermediate.completed",
      "tool_call",
      "approval.required",
    ]);
    expect(publishedEvents.filter((event) => event.type === "message.intermediate.completed")).to.have.length(1);
    expect(publishedEvents.map((event) => event.sequence)).to.deep.equal([1, 2, 3, 4]);
  });

  it("includes recovered pre-approval intermediate text in the final persisted assistant message", async () => {
    restoreLegacyCheckpoint("run-1");
    const run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "running",
      statusDetail: "waiting_for_approval",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async (value) => value);
    messageRepository.getMessage.resolves(null);
    messageRepository.save.callsFake(async (message) => message);
    runRecoverySnapshotService.getSnapshot.resolves({
      runId: "run-1",
      conversationId: "conversation-1",
      status: "running",
      statusDetail: "waiting_for_approval",
      latestSequence: 4,
      partialMessage: {
        messageId: null,
        text: "",
        contentItems: [
          { type: "reasoning_text", text: "I need to inspect this before asking for approval." },
          { type: "text", contentItemId: "gaia_text_1", text: "Got it - I will use random values." },
          { type: "intermediate_text", text: "Ok, I am going to call the approval tools in steps." },
        ],
      },
      resultMessageId: null,
      errorMessage: null,
    } as any);
    chatService.executeEvents.returns(
      (async function*() {
        yield {
          event: "message.completed",
          type: "message.completed",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Done with the approved tools." }],
          },
        } as any;
      })() as any,
    );
    runEventSequenceGenerator.next.onCall(0).resolves(5);
    runEventSequenceGenerator.next.onCall(1).resolves(6);

    await engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      model: "gpt-4.1",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });

    sinon.assert.calledOnce(runRecoverySnapshotService.getSnapshot);
    sinon.assert.calledWithMatch(chatService.executeEvents, {
      assistantContentPrefix: [
        { type: "reasoning_text", text: "I need to inspect this before asking for approval." },
        {
          type: "intermediate_text",
          contentItemId: "gaia_text_1",
          text: "Got it - I will use random values."
        },
        { type: "intermediate_text", text: "Ok, I am going to call the approval tools in steps." },
      ],
    });

    sinon.assert.calledOnce(messageRepository.save);

    const finalMessage = messageRepository.save.getCall(0).args[0] as any;

    expect(finalMessage.content).to.deep.equal([
      { type: "reasoning_text", text: "I need to inspect this before asking for approval." },
      {
        type: "intermediate_text",
        contentItemId: "gaia_text_1",
        text: "Got it - I will use random values."
      },
      { type: "intermediate_text", text: "Ok, I am going to call the approval tools in steps." },
      { type: "text", contentItemId: "gaia_text_2", text: "Done with the approved tools." },
    ]);
  });

  for (const model of ["meta/muse-wonder-1.0", "meta/muse-spark-1.3", "openai/gpt-6.1-sol"]) {
    for (const repeatsSummary of [false, true]) {
      it(`upserts revised ${model} reasoning in saved Runs when completion ${repeatsSummary ? "repeats" : "omits"} summaries`, async () => {
        const run: Run = {
          id: "run-1",
          conversationId: "conversation-1",
          triggerMessageId: "message-1",
          userId: "user-1",
          status: "queued",
          engineType: "native",
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        const revisedSummary: ContentItem = {
          type: "reasoning_text",
          contentItemId: "gaia_reasoning_1",
          text: "Updated plan.",
        };
        const distinctSummary: ContentItem = {
          ...revisedSummary,
          contentItemId: "gaia_reasoning_2",
        };
        const answer: ContentItem = {
          type: "text",
          contentItemId: "gaia_text_1",
          text: "Finished.",
        };

        runRepository.getById.resolves(run);
        runRepository.update.callsFake(async value => Object.assign(run, value));
        messageRepository.getMessage.resolves(null);
        messageRepository.save.callsFake(async message => message);
        runEventSequenceGenerator.next.callsFake(async () => runEventSequenceGenerator.next.callCount);
        chatService.executeEvents.returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
          for (const text of ["Initial plan.", "Updated plan.", "Updated plan."]) {
            yield {
              event: "message.reasoning_text.done",
              contentItemId: "gaia_reasoning_1",
              text,
            };
          }

          yield {
            event: "message.reasoning_text.done",
            contentItemId: "gaia_reasoning_2",
            text: "Updated plan.",
          };
          yield {
            event: "message.completed",
            message: {
              role: "assistant",
              conversationId: run.conversationId,
              content: repeatsSummary ? [revisedSummary, distinctSummary, answer] : [answer],
            },
          };
        })());

        await engine.startRun({
          runId: run.id,
          userId: run.userId,
          conversationId: run.conversationId,
          triggerMessageId: run.triggerMessageId!,
          model,
          instructions: "Be helpful",
          trimmedMessageHistory: [],
        });

        sinon.assert.calledOnce(messageRepository.save);

        const expectedContent = [revisedSummary, distinctSummary, answer];
        const completions = runEventBus.publish.getCalls()
          .map(call => call.args[0])
          .filter(event => event.type === "message.completed");
        const payload = completions[0]?.payload as { message: { content: ContentItem[] } } | undefined;

        expect(messageRepository.save.firstCall.args[0].content).to.deep.equal(expectedContent);
        expect(completions).to.have.length(1);
        expect(payload?.message.content).to.deep.equal(expectedContent);
        expect(run.status).to.equal("completed");
      });
    }
  }

  it("preserves completed message content order when tool invocation updates are also in the prefix", async () => {
    const run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;
    const toolStarted = {
      type: "tool_invocation",
      toolInvocationId: "ti-weather",
      contentItemId: "gaia_tool_invocation_weather",
      toolId: "weather",
      functionName: "get_current_weather",
      status: "started",
    };
    const toolCompleted = {
      ...toolStarted,
      status: "completed",
      displayResult: {
        value: { temperature: "71" },
        collapsed: [],
        redactions: [],
      },
    };

    runRepository.getById.callsFake(async () => {
      if (runRepository.getById.callCount === 1) {
        return run;
      }

      return {
        ...run,
        status: "running",
        updatedAt: new Date("2026-03-23T00:00:01Z"),
      } as any;
    });
    runRepository.update.callsFake(async (value) => value);
    messageRepository.getMessage.resolves(null);
    messageRepository.save.callsFake(async (message) => ({
      ...message,
      sequence: 7,
    } as any));
    chatService.executeEvents.returns(
      (async function*() {
        yield {
          event: "message.reasoning_text.done",
          type: "message.reasoning_text.done",
          text: "I should check the weather before answering.",
        };
        yield {
          event: "message.tool_invocation.updated",
          type: "message.tool_invocation.updated",
          toolInvocation: toolStarted,
        };
        yield {
          event: "message.tool_invocation.updated",
          type: "message.tool_invocation.updated",
          toolInvocation: toolCompleted,
        };
        yield {
          event: "message.completed",
          type: "message.completed",
          message: {
            role: "assistant",
            content: [
              { type: "reasoning_text", text: "I should check the weather before answering." },
              toolStarted,
              { type: "text", text: "It is 71 degrees." },
            ],
            conversationId: "conversation-1",
          },
        };
      })() as any,
    );
    runEventSequenceGenerator.next.onCall(0).resolves(1);
    runEventSequenceGenerator.next.onCall(1).resolves(2);
    runEventSequenceGenerator.next.onCall(2).resolves(3);
    runEventSequenceGenerator.next.onCall(3).resolves(4);
    runEventSequenceGenerator.next.onCall(4).resolves(5);

    await engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      model: "gpt-4.1",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });

    sinon.assert.calledOnce(messageRepository.save);

    const savedMessage = messageRepository.save.getCall(0).args[0] as any;

    expect(savedMessage.content).to.deep.equal([
      { type: "reasoning_text", text: "I should check the weather before answering." },
      toolCompleted,
      { type: "text", contentItemId: "gaia_text_1", text: "It is 71 degrees." },
    ]);
  });

  it("preserves recovered approval-resume content order when the completed stream event repeats display items out of order", async () => {
    restoreLegacyCheckpoint("run-1");
    const run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "running",
      statusDetail: "waiting_for_approval",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;
    const reasoning = { type: "reasoning_text" as const, text: "I should plan before calling tools." };
    const approvalToolRequiresApproval = {
      type: "tool_invocation" as const,
      toolInvocationId: "ti-approval",
      contentItemId: "gaia_tool_invocation_approval",
      toolId: "approval_demo",
      functionName: "approval_required_calculator",
      status: "requires_approval" as const,
    };
    const approvalToolCompleted = {
      ...approvalToolRequiresApproval,
      status: "completed" as const,
      displayResult: { value: { result: 42 }, collapsed: [], redactions: [] },
    };
    const weatherToolCompleted = {
      type: "tool_invocation" as const,
      toolInvocationId: "ti-weather",
      contentItemId: "gaia_tool_invocation_weather",
      toolId: "weather",
      functionName: "get_current_weather",
      status: "completed" as const,
    };

    runRepository.getById.callsFake(async () => {
      if (runRepository.getById.callCount === 1) {
        return run;
      }

      return { ...run, status: "running", statusDetail: undefined } as any;
    });
    runRepository.update.callsFake(async (value) => value);
    messageRepository.getMessage.resolves(null);
    messageRepository.save.callsFake(async (message) => ({ ...message, sequence: 7 } as any));
    runRecoverySnapshotService.getSnapshot.resolves({
      runId: "run-1",
      conversationId: "conversation-1",
      status: "running",
      statusDetail: "waiting_for_approval",
      latestSequence: 10,
      partialMessage: {
        messageId: null,
        text: "",
        contentItems: [reasoning, approvalToolRequiresApproval],
      },
      resultMessageId: null,
      errorMessage: null,
    } as any);
    chatService.executeEvents.returns(
      (async function*() {
        yield {
          event: "message.completed",
          type: "message.completed",
          message: {
            role: "assistant",
            conversationId: "conversation-1",
            content: [
              approvalToolCompleted,
              weatherToolCompleted,
              reasoning,
              { type: "text", text: "Done." },
            ],
          },
        };
      })() as any,
    );
    runEventSequenceGenerator.next.onCall(0).resolves(1);
    runEventSequenceGenerator.next.onCall(1).resolves(2);

    await engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      model: "gpt-4.1",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });

    sinon.assert.calledWithMatch(chatService.executeEvents, {
      assistantContentPrefix: [reasoning, approvalToolRequiresApproval],
    });

    const savedMessage = messageRepository.save.getCall(0).args[0] as any;

    expect(savedMessage.content).to.deep.equal([
      reasoning,
      approvalToolCompleted,
      weatherToolCompleted,
      { type: "text", contentItemId: "gaia_text_1", text: "Done." },
    ]);
  });

  it("stops without terminal side effects when execution control is lost", async () => {
    const approvals = sinon.createStubInstance(DefaultRunApprovalService);
    const observeSkippedAttempt = sinon.spy();

    Object.assign(engine, { runApprovalService: approvals, traces: { observeSkippedAttempt } });
    const run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;

    runRepository.getById.resolves(run);
    runRepository.update.callsFake(async (value) => value);
    chatService.executeEvents.returns(
      (async function*() {
        yield { event: "message.delta", delta: "partial" };
      })() as any,
    );

    await engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      model: "gpt-4.1",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
      subagentCoordination: true,
      executionControl: {
        shouldContinue: () => false,
        getStopReason: () => "lease_lost",
      },
    });

    sinon.assert.calledOnceWithExactly(observeSkippedAttempt, run.id, 'lease_lost');
    sinon.assert.calledOnce(runRepository.update);
    sinon.assert.notCalled(runEventRepository.append);
    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(conversationActivityService.recordMessageActivity);
    sinon.assert.notCalled(approvals.getActiveCheckpointForRun);
    sinon.assert.notCalled(chatService.executeEvents);
  });

  it("requests cancellation for active runs and publishes a cancellation signal", async () => {
    const clock = sinon.useFakeTimers();

    try {
      const runningRun = {
        id: "run-1",
        conversationId: "conversation-1",
        triggerMessageId: "message-1",
        userId: "user-1",
        status: "running",
        engineType: "native",
        createdAt: new Date("2026-03-23T00:00:00Z"),
        updatedAt: new Date("2026-03-23T00:00:00Z"),
      } as any;

      runRepository.getById.resolves(runningRun);
      runRepository.update.callsFake(async (value) => value);
      runEventSequenceGenerator.next.onFirstCall().resolves(1);

      const result = await engine.cancelRun("run-1");

      expect(result).to.deep.equal({ runId: "run-1", status: "cancelling" });
      sinon.assert.calledOnce(runRepository.update);

      const updatedRun = runRepository.update.getCall(0).args[0] as any;

      expect(updatedRun.statusDetail).to.equal("cancelling");
      expect(updatedRun.cancelRequestedAt).to.be.instanceOf(Date);
      sinon.assert.calledOnce(runEventRepository.append);
      expect((runEventRepository.append.getCall(0).args[0] as any).type).to.equal("run.cancel_requested");
      sinon.assert.calledOnce(runCancellationBus.publish);
      sinon.assert.notCalled(runEventSequenceGenerator.clear);
    } finally {
      clock.restore();
    }
  });

  function startCancellableExecution() {
    const interrupted = createDeferred<void>();
    const sequence = new InMemoryRunEventSequenceGenerator();
    let run: Run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    runRepository.getById.callsFake(async () => ({ ...run }));
    runRepository.update.callsFake(async value => {
      run = { ...value };

      return { ...run };
    });
    runEventSequenceGenerator.initialize.callsFake((id, initial) => sequence.initialize(id, initial));
    runEventSequenceGenerator.next.callsFake(id => sequence.next(id));
    runEventSequenceGenerator.clear.callsFake(id => sequence.clear(id));
    let listener: (() => void) | undefined;

    runCancellationBus.subscribe.callsFake(async (_id, callback) => {
      listener = callback;

      return () => {
        listener = undefined;
      };
    });
    runCancellationBus.publish.callsFake(async () => {
      listener?.();
    });
    chatService.executeEvents.callsFake(({ abortSignal }) => (async function*(): AsyncGenerator<LLMExecutionEvent> {
      yield { event: "message.delta", delta: "Retained partial" } as LLMExecutionEvent;

      await new Promise<void>(resolve => {
        abortSignal!.addEventListener("abort", () => {
          interrupted.resolve();
          resolve();
        }, { once: true });
      });

      throw new Error("run_cancel_requested");
    })());

    const execution = engine.startRun({
      runId: run.id,
      userId: run.userId,
      conversationId: run.conversationId,
      triggerMessageId: run.triggerMessageId!,
      model: "test/model",
      instructions: "Test cancellation",
      trimmedMessageHistory: [],
    });

    return {
      execution,
      interrupted: interrupted.promise,
      interrupt: () => listener?.(),
      get run() {
        return run;
      },
    };
  }

  it("interrupts generation while streamed events are still waiting for persistence", async () => {
    const clock = sinon.useFakeTimers();
    const batch = createDeferred<void>();
    const running = startCancellableExecution();

    runEventRepository.appendMany.onFirstCall().returns(batch.promise);
    runRecoverySnapshotService.getSnapshot.resolves({
      runId: running.run.id,
      conversationId: running.run.conversationId,
      status: "running",
      latestSequence: 1,
      partialMessage: {
        messageId: null,
        contentItems: [{ type: "text", contentItemId: "gaia_text_1", text: "Retained partial" }],
      },
      resultMessageId: null,
      errorMessage: null,
    });
    let cancellation: Promise<unknown> | undefined;

    try {
      await clock.tickAsync(0);

      sinon.assert.calledOnce(runEventRepository.appendMany);

      cancellation = engine.cancelRun(running.run.id);

      await clock.tickAsync(0);

      sinon.assert.calledOnce(runCancellationBus.publish);

      await running.interrupted;

      expect(running.run.cancelRequestedAt).to.be.instanceOf(Date);
      expect(runEventRepository.append.getCalls().some(call => call.args[0].type === "run.cancelled")).to.equal(false);

      batch.resolve();

      await Promise.all([running.execution, cancellation]);

      const events = runEventBus.publish.getCalls().map(call => call.args[0]);

      expect(events.map(event => event.type)).to.deep.equal(["message.delta", "run.cancel_requested", "run.cancelled"]);
      expect(events.map(event => event.sequence)).to.deep.equal([1, 2, 3]);
      expect(running.run.status).to.equal("cancelled");
      expect(messageRepository.save.firstCall.args[0].content).to.deep.include({
        type: "text", contentItemId: "gaia_text_1", text: "Retained partial",
      });
      sinon.assert.calledOnce(chatService.executeEvents);
    } finally {
      batch.resolve();
      running.interrupt();

      await Promise.allSettled([running.execution, cancellation]);

      clock.restore();
    }
  });

  for (const blockedStage of ['append', 'publish'] as const) {
    it(`aborts before a slow cancellation ${blockedStage}, then finalizes events and recovery in order`, async () => {
      const clock = sinon.useFakeTimers();
      const publication = createDeferred<void>();
      const published: RunEvent[] = [];

      runEventRepository.append.callsFake(async event => {
        if (event.type === 'run.cancel_requested' && blockedStage === 'append') {
          await publication.promise;
        }
      });
      runEventBus.publish.callsFake(async event => {
        if (event.type === 'run.cancel_requested' && blockedStage === 'publish') {
          await publication.promise;
        }

        published.push(event);
      });
      const state: { projection: RunRecoveryProjection | null } = { projection: null };
      const projections: RunRecoveryProjectionRepository = {
        getByRunId: async () => state.projection,
        saveIfSequenceAdvances: async value => {
          state.projection = value;

          return true;
        },
        saveIfSequenceIsCurrentOrNewer: async () => true,
        deleteTerminalProjectionsOlderThan: async () => 0,
      };

      configService.getOptionalBoolean.withArgs('queues.registry.runs.recovery.projection.enabled').returns(true);
      Object.assign(engine, {
        runRecoveryProjectionService: new RunRecoveryProjectionServiceImpl(
          configService,
          loggerService,
          metricsService,
          runEventTimingTracker,
          projections,
        ),
      });
      const running = startCancellableExecution();
      let cancellation: Promise<unknown> | undefined;

      try {
        await clock.tickAsync(0);

        cancellation = engine.cancelRun(running.run.id);

        await clock.tickAsync(0);

        sinon.assert.calledOnce(runCancellationBus.publish);
        sinon.assert.callOrder(runRepository.update, runCancellationBus.publish);

        await running.interrupted;

        expect(running.run.cancelRequestedAt).to.be.instanceOf(Date);
        expect(running.run.status).to.equal('running');
        expect(published.map(event => event.type)).to.deep.equal(['message.delta']);

        publication.resolve();

        await Promise.all([running.execution, cancellation]);
        await clock.tickAsync(0);

        expect(published.map(event => event.type)).to.deep.equal([
          'message.delta', 'run.cancel_requested', 'run.cancelled',
        ]);
        expect(published.map(event => event.sequence)).to.deep.equal([1, 2, 3]);
        expect(state.projection?.status).to.equal('cancelled');
        expect(state.projection?.latestSequence).to.equal(3);
        expect(state.projection?.partialContentItems).to.deep.include({
          type: 'text', contentItemId: 'gaia_text_1', text: 'Retained partial',
        });
        expect(metricsService.incrementCounter.getCalls().some(call =>
          call.args[0] === 'run_recovery_projection_gaps_total',
        )).to.equal(false);
      } finally {
        publication.resolve();
        running.interrupt();

        await Promise.allSettled([running.execution, cancellation]);

        clock.restore();
      }
    });
  }

  it("republishes a repeated Stop without allocating another cancellation event", async () => {
    const clock = sinon.useFakeTimers();
    const run: Run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "running",
      statusDetail: "cancelling",
      engineType: "native",
      cancelRequestedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    runRepository.getById.resolves(run);

    try {
      expect(await engine.cancelRun(run.id)).to.deep.equal({ runId: run.id, status: "cancelling" });

      sinon.assert.calledOnceWithExactly(runCancellationBus.publish, run.id);
      sinon.assert.notCalled(runEventSequenceGenerator.next);
      sinon.assert.notCalled(runEventRepository.append);
      sinon.assert.notCalled(runRepository.update);
    } finally {
      clock.restore();
    }
  });

  for (const status of ['queued', 'running'] as const) {
    it(`finalizes a premarked ${status} worker closure after bounded grace despite repeated recovery signals`, async () => {
      const clock = sinon.useFakeTimers();
      const requestedAt = new Date();
      const run: Run = {
        id: 'closing-child',
        userId: 'owner',
        conversationId: 'child-conversation',
        triggerMessageId: 'input',
        subagentId: 'closing-worker',
        parentRunId: 'parent',
        rootRunId: 'parent',
        status,
        statusDetail: status === 'queued' ? 'queued_subagent' : 'waiting_for_approval',
        engineType: 'native',
        cancelRequestedAt: requestedAt,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      runRepository.getById.callsFake(async () => ({ ...run }));
      runRepository.update.callsFake(async value => {
        Object.assign(run, value);

        return { ...run };
      });
      configService.getOptionalNumber.withArgs('runs.cancellation.forceFinalizeAfterMs').returns(2000);
      const approvals = sinon.createStubInstance(DefaultRunApprovalService);
      const terminal = sinon.stub().callsFake(async () => {
        expect(run.status).to.equal('cancelled');
        expect(runEventBus.publish.getCalls().some(call => call.args[0].type === 'run.cancelled')).to.equal(true);
      });

      Object.assign(engine, { runApprovalService: approvals, subagents: { onRunTerminal: terminal } });

      try {
        expect(await engine.cancelRun(run.id)).to.deep.equal({ runId: run.id, status: 'cancelling' });
        sinon.assert.calledOnceWithExactly(runCancellationBus.publish, run.id);
        sinon.assert.notCalled(runRepository.update);
        sinon.assert.notCalled(approvals.cancelActiveCheckpoint);
        await clock.tickAsync(1000);
        await engine.cancelRun(run.id);
        await clock.tickAsync(999);

        expect(run.status).to.equal(status);

        await clock.tickAsync(1);

        expect(run.status).to.equal('cancelled');
        expect(run.statusDetail).to.be.undefined;
        expect(run.cancelRequestedAt).to.equal(requestedAt);
        sinon.assert.calledTwice(runCancellationBus.publish);
        sinon.assert.calledOnceWithExactly(approvals.cancelActiveCheckpoint, run.id);
        sinon.assert.calledOnceWithExactly(terminal, run.id, run.userId);
        const events = runEventRepository.append.getCalls().map(call => call.args[0]);

        expect(events.map(event => event.type)).to.deep.equal(['run.cancelled']);
        expect(events[0].payload).to.include({ source: 'cancel_grace_elapsed' });
        sinon.assert.notCalled(chatService.executeEvents);
        await clock.tickAsync(2000);

        sinon.assert.calledOnce(runRepository.update);
        sinon.assert.calledOnce(terminal);
      } finally {
        clock.restore();
      }
    });
  }

  it("preserves a completion that wins the race with cancellation", async () => {
    const run: Run = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "running",
      engineType: "native",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const completed: Run = { ...run, status: "completed", resultMessageId: "result-1" };

    runRepository.getById.resolves(run);
    runRepository.update.resolves(completed);

    await engine.cancelRun(run.id);

    expect(completed.status).to.equal("completed");
    expect(completed.resultMessageId).to.equal("result-1");
    sinon.assert.notCalled(runCancellationBus.publish);
    sinon.assert.notCalled(runEventRepository.append);
  });

  for (const statusDetail of [undefined, 'waiting_for_recovery', 'waiting_for_approval'] as const) {
    it(`stops workspace compute when cancelling ${statusDetail ?? 'queued'} Runs without an active execution`, async () => {
      const clock = sinon.useFakeTimers();
      const run: Run = {
        id: 'parked-run',
        userId: 'owner',
        conversationId: 'conversation',
        triggerMessageId: 'input',
        status: statusDetail ? 'running' : 'queued',
        statusDetail,
        engineType: 'native',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      runRepository.getById.callsFake(async () => ({ ...run }));
      runRepository.update.callsFake(async value => {
        Object.assign(run, value);

        return { ...run };
      });
      const onRunTerminal = sinon.stub().callsFake(async () => {
        expect(run.status).to.equal('cancelled');
        expect(runEventBus.publish.getCalls().some(call => call.args[0].type === 'run.cancelled')).to.equal(true);
      });

      Object.assign(engine, { workspaces: { onRunTerminal } });

      try {
        await engine.cancelRun(run.id);
        await clock.tickAsync(2_000);

        sinon.assert.calledOnceWithExactly(onRunTerminal, run.id, run.userId);
        sinon.assert.notCalled(chatService.executeEvents);
        expect(run.status).to.equal('cancelled');
      } finally {
        clock.restore();
      }
    });
  }

  it("force-finalizes active cancellation after the grace period", async () => {
    const clock = sinon.useFakeTimers();

    try {
      const runningRun = {
        id: "run-1",
        conversationId: "conversation-1",
        triggerMessageId: "message-1",
        userId: "user-1",
        status: "running",
        engineType: "native",
        createdAt: new Date("2026-03-23T00:00:00Z"),
        updatedAt: new Date("2026-03-23T00:00:00Z"),
      } as any;
      const cancellingRun = {
        ...runningRun,
        statusDetail: "cancelling",
        cancelRequestedAt: new Date("2026-03-23T00:00:01Z"),
      } as any;

      runRepository.getById.onCall(0).resolves(runningRun);
      runRepository.getById.onCall(1).resolves(cancellingRun);
      runRepository.getById.onCall(2).resolves(cancellingRun);
      runRepository.update.callsFake(async (value) => value);
      runEventSequenceGenerator.next.onCall(0).resolves(1);
      runEventSequenceGenerator.next.onCall(1).resolves(2);
      runRecoverySnapshotService.getSnapshot.resolves({
        runId: "run-1",
        conversationId: "conversation-1",
        status: "running",
        latestSequence: 1,
        partialMessage: null,
        resultMessageId: null,
        errorMessage: null,
      } as any);

      const result = await engine.cancelRun("run-1");

      expect(result).to.deep.equal({ runId: "run-1", status: "cancelling" });

      await clock.tickAsync(2_000);

      sinon.assert.calledTwice(runRepository.update);

      const cancelledRun = runRepository.update.getCall(1).args[0] as any;

      expect(cancelledRun.status).to.equal("cancelled");
      expect(cancelledRun.statusDetail).to.be.undefined;
      sinon.assert.calledTwice(runEventRepository.append);
      expect((runEventRepository.append.getCall(1).args[0] as any).type).to.equal("run.cancelled");
      expect((runEventRepository.append.getCall(1).args[0] as any).payload.source).to.equal("cancel_grace_elapsed");
      sinon.assert.calledOnce(runLiveEventBuffer.clear as sinon.SinonStub);
      sinon.assert.calledWith(runEventSequenceGenerator.clear, "run-1");
    } finally {
      clock.restore();
    }
  });

  it("does not force-finalize a cancellation that has already reached a terminal state", async () => {
    const clock = sinon.useFakeTimers();

    try {
      const runningRun = {
        id: "run-1",
        conversationId: "conversation-1",
        triggerMessageId: "message-1",
        userId: "user-1",
        status: "running",
        engineType: "native",
        createdAt: new Date("2026-03-23T00:00:00Z"),
        updatedAt: new Date("2026-03-23T00:00:00Z"),
      } as any;
      const completedRun = {
        ...runningRun,
        status: "completed",
        statusDetail: undefined,
        cancelRequestedAt: new Date("2026-03-23T00:00:01Z"),
      } as any;

      runRepository.getById.onCall(0).resolves(runningRun);
      runRepository.getById.onCall(1).resolves(completedRun);
      runRepository.update.callsFake(async (value) => value);
      runEventSequenceGenerator.next.onCall(0).resolves(1);

      await engine.cancelRun("run-1");
      await clock.tickAsync(2_000);

      sinon.assert.calledOnce(runRepository.update);
      sinon.assert.calledOnce(runEventRepository.append);
      expect((runEventRepository.append.getCall(0).args[0] as any).type).to.equal("run.cancel_requested");
      sinon.assert.notCalled(runRecoverySnapshotService.getSnapshot);
    } finally {
      clock.restore();
    }
  });

  it("finalizes cancellation when the active run is aborted", async () => {
    const queuedRun = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;
    const cancellingRun = {
      ...queuedRun,
      status: "running",
      statusDetail: "cancelling",
      cancelRequestedAt: new Date("2026-03-23T00:00:01Z"),
    } as any;

    let cancellationListener: (() => void) | undefined;

    runRepository.getById.onCall(0).resolves(queuedRun);
    runRepository.getById.onCall(1).resolves(cancellingRun);
    runRepository.update.callsFake(async (value) => value);
    messageRepository.getMessage.resolves(null);
    runCancellationBus.subscribe.callsFake(async (_runId, listener) => {
      cancellationListener = listener;

      return () => { };
    });
    runEventSequenceGenerator.next.onFirstCall().resolves(1);
    runEventSequenceGenerator.next.onSecondCall().resolves(2);
    runRecoverySnapshotService.getSnapshot.resolves({
      runId: "run-1",
      conversationId: "conversation-1",
      status: "running",
      latestSequence: 1,
      partialMessage: {
        messageId: null,
        contentItems: [{ type: "text", contentItemId: "gaia_text_1", text: "partial" }],
      },
      resultMessageId: null,
      errorMessage: null,
    } as any);
    chatService.executeEvents.callsFake(({ abortSignal }: any) => {
      return (async function*() {
        yield { event: "message.delta", delta: "partial" };
        cancellationListener?.();

        if (abortSignal?.aborted) {
          throw new Error("run_cancel_requested");
        }
      })() as any;
    });

    await engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      model: "gpt-4.1",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });

    sinon.assert.calledTwice(runRepository.update);

    const cancelledRun = runRepository.update.getCall(1).args[0] as any;
    const persistedMessage = messageRepository.save.getCall(0).args[0] as any;

    expect(cancelledRun.status).to.equal("cancelled");
    expect(cancelledRun.resultMessageId).to.equal(persistedMessage.id);
    sinon.assert.calledOnce(messageRepository.save);
    expect(persistedMessage).to.deep.include({
      role: "assistant",
      conversationId: "conversation-1",
    });
    expect(persistedMessage.content).to.deep.equal([
      { type: "text", contentItemId: "gaia_text_1", text: "partial" },
    ]);
    sinon.assert.calledOnce(runEventRepository.append);
    expect((runEventRepository.append.getCall(0).args[0] as any).type).to.equal("run.cancelled");
    expect((runEventRepository.append.getCall(0).args[0] as any).payload.resultMessageId).to.equal(persistedMessage.id);
    sinon.assert.calledOnce(runRecoverySnapshotService.getSnapshot);
    sinon.assert.calledOnce(runEventSequenceGenerator.clear);
    sinon.assert.calledWith(metricsService.incrementCounter, "runs_cancelled_total", 1, sinon.match.object);
  });

  it("does not persist a cancelled assistant message when no partial output exists", async () => {
    const queuedRun = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;
    const cancellingRun = {
      ...queuedRun,
      status: "running",
      statusDetail: "cancelling",
      cancelRequestedAt: new Date("2026-03-23T00:00:01Z"),
    } as any;

    let cancellationListener: (() => void) | undefined;

    runRepository.getById.onCall(0).resolves(queuedRun);
    runRepository.getById.onCall(1).resolves(cancellingRun);
    runRepository.update.callsFake(async (value) => value);
    runCancellationBus.subscribe.callsFake(async (_runId, listener) => {
      cancellationListener = listener;

      return () => { };
    });
    runRecoverySnapshotService.getSnapshot.resolves({
      runId: "run-1",
      conversationId: "conversation-1",
      status: "running",
      latestSequence: 0,
      partialMessage: null,
      resultMessageId: null,
      errorMessage: null,
    } as any);
    runEventSequenceGenerator.next.onFirstCall().resolves(1);
    chatService.executeEvents.callsFake(({ abortSignal }: any) => {
      return (async function*() {
        cancellationListener?.();

        if (abortSignal?.aborted) {
          throw new Error("run_cancel_requested");
        }

        yield* [];
      })() as any;
    });

    await engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      model: "gpt-4.1",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });

    const cancelledRun = runRepository.update.getCall(1).args[0] as any;

    expect(cancelledRun.status).to.equal("cancelled");
    expect(cancelledRun.resultMessageId).to.be.undefined;
    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.calledOnce(runEventRepository.append);
    expect((runEventRepository.append.getCall(0).args[0] as any).type).to.equal("run.cancelled");
    sinon.assert.calledOnce(runEventSequenceGenerator.clear);
    sinon.assert.calledWith(metricsService.incrementCounter, "runs_cancelled_total", 1, sinon.match.object);
  });

  it("creates a conversation response notification after a run completes with a persisted assistant message", async () => {
    const queuedRun = {
      id: 'run-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-1',
      userId: 'user-1',
      status: 'queued',
      engineType: 'native',
      createdAt: new Date('2026-03-23T00:00:00Z'),
      updatedAt: new Date('2026-03-23T00:00:00Z'),
    } as any;
    const runningRun = {
      ...queuedRun,
      status: 'running',
      updatedAt: new Date('2026-03-23T00:00:01Z'),
    } as any;

    let getByIdCall = 0;

    runRepository.getById.callsFake(async () => {
      getByIdCall += 1;

      return getByIdCall === 1 ? queuedRun : runningRun;
    });
    runRepository.update.callsFake(async (value) => value);
    chatService.executeEvents.callsFake(() => {
      return (async function*() {
        yield {
          event: 'message.completed',
          type: 'message.completed',
          message: {
            role: 'assistant',
            conversationId: 'conversation-1',
            content: [{ type: 'text', text: 'Completed response' }],
          },
          sequence_number: 1,
        };
      })() as any;
    });

    await engine.startRun({
      runId: 'run-1',
      userId: 'user-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-1',
      model: 'gpt-4.1',
      instructions: 'Be helpful',
      trimmedMessageHistory: [],
    });

    sinon.assert.calledOnce(conversationResponseNotificationService.notifyCompletedResponse as sinon.SinonStub);
    sinon.assert.calledWithMatch(
      conversationResponseNotificationService.notifyCompletedResponse as sinon.SinonStub,
      sinon.match({
        userId: 'user-1',
        conversationId: 'conversation-1',
      }),
    );
  });

  for (const code of ['tool_preparation_failed', 'provider_request_rejected'] as const) {
    it(`finalizes only this run's unprepared invocations for ${code} and preserves their replay status`, async () => {
      const run: Run = {
        id: 'run-1', userId: 'user-1', conversationId: 'conversation-1', triggerMessageId: 'message-1',
        status: 'queued', engineType: 'native', createdAt: new Date(), updatedAt: new Date(),
      };
      const invocations: ToolInvocation[] = [
        ['unprepared', 'started', run.id], ['completed', 'completed', run.id],
        ['rejected', 'rejected', run.id], ['previous-run', 'started', 'prior-run'],
      ].map(([id, status, runId]) => ({
        id, runId, toolId: 'fixture', functionName: 'fixture_operation',
        status: status as ToolInvocation['status'], createdAt: new Date(), updatedAt: new Date(),
      }));
      const stored = new Map(invocations.map(invocation => [invocation.id, invocation]));
      const content = invocations.map(toToolInvocationContentItem);
      let sequence = 0;
      runEventSequenceGenerator.next.callsFake(async () => ++sequence);
      runRepository.getById.resolves(run);
      runRepository.update.callsFake(async value => value);
      messageRepository.getMessage.resolves(null);
      toolInvocationRepository.getById.callsFake(async id => stored.get(id) ?? null);
      toolInvocationRepository.upsert.callsFake(async value => {
        const saved = { ...value, updatedAt: new Date(), createdAt: new Date() };
        stored.set(saved.id, saved);

        return saved;
      });
      runRecoverySnapshotService.getSnapshot.resolves({
        runId: run.id, conversationId: run.conversationId, status: 'running', latestSequence: 1,
        partialMessage: { messageId: null, contentItems: content }, resultMessageId: null, errorMessage: null,
      });
      chatService.executeEvents.callsFake(() => (async function*(): AsyncGenerator<LLMExecutionEvent> {
        for (const item of content) {
          yield { event: 'message.tool_invocation.updated', toolInvocation: item } as LLMExecutionEvent;
        }

        throw createAIExecutionFailure(code, new Error('private-preparation-sentinel'));
      })());

      await expect(engine.startRun({
        runId: run.id, userId: run.userId, conversationId: run.conversationId, triggerMessageId: 'message-1',
        model: 'test/model', instructions: 'Test', trimmedMessageHistory: [],
      })).to.be.rejectedWith(createAIExecutionFailure(code).message);

      const expectedStatus = code === 'tool_preparation_failed' ? 'failed' : 'started';
      const savedContent = messageRepository.save.firstCall.args[0].content;

      expect(savedContent[0]).to.include({ toolInvocationId: 'unprepared', status: expectedStatus });
      expect(savedContent.slice(1)).to.deep.equal(content.slice(1));
      expect(stored.get('unprepared')?.status).to.equal(expectedStatus);
      expect(toolInvocationRepository.upsert.callCount).to.equal(code === 'tool_preparation_failed' ? 1 : 0);
      expect(run.errorCode).to.equal(code);

      const events = runEventRepository.append.getCalls().map(call => call.args[0]);
      const projection = events.reduce((value, event) => foldRunRecoveryProjection(value, run, event), createBaseRunRecoveryProjection(run));
      const reloaded = buildRunRecoverySnapshotFromProjection(projection);

      expect(reloaded.partialMessage?.contentItems?.[0]).to.include({ toolInvocationId: 'unprepared', status: expectedStatus });
      expect(JSON.stringify(reloaded)).not.to.include('private-preparation-sentinel');

      if (code === 'tool_preparation_failed') {
        expect(savedContent[0]).to.have.nested.property('displayResult.value.error.executionState', 'not_executed');
        expect(events.some(event => event.type === 'message.tool_invocation.updated'
          && (event.payload as { toolInvocation?: { status?: string } }).toolInvocation?.status === 'failed')).to.equal(true);
      }

      sinon.assert.calledOnce(chatService.executeEvents);
    });
  }

  for (const metadataAvailable of [true, false]) {
    it(`preserves failed partial tool output with canonical outcomes ${metadataAvailable ? 'available' : 'temporarily unavailable'}`, async () => {
      restoreLegacyCheckpoint('failed-tool-projection');
      const run: Run = {
        id: 'failed-tool-projection',
        userId: 'owner',
        conversationId: 'conversation',
        triggerMessageId: 'input',
        status: 'queued',
        engineType: 'native',
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const accepted: ToolInvocation = {
        id: 'accepted-spawn',
        runId: run.id,
        contentItemId: 'original-spawn-row',
        toolId: 'subagent_spawn',
        functionName: 'subagent_spawn',
        status: 'completed',
        displayArguments: { value: { task: '[redacted]' } },
        displayResult: { value: { accepted: true, id: 'worker' } },
        providerRefs: [{ provider: 'private-provider', providerToolCallId: 'PRIVATE provider call' }],
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const uncertain: ToolInvocation = {
        ...accepted,
        id: 'uncertain-tool',
        contentItemId: 'uncertain-row',
        toolId: 'workspace_exec',
        functionName: 'workspace_exec',
        status: 'executing',
        displayResult: undefined
      };
      const cancelled: ToolInvocation = {
        ...accepted,
        id: 'cancelled-tool',
        contentItemId: 'cancelled-row',
        status: 'cancelled',
        displayResult: undefined
      };
      const staleAccepted = { ...toToolInvocationContentItem(accepted), status: 'executing' as const };

      delete staleAccepted.displayResult;
      const content: ContentItem[] = [staleAccepted, { type: 'text', text: 'Retained progress' },
        toToolInvocationContentItem(uncertain), toToolInvocationContentItem(cancelled)];

      runRepository.getById.resolves(run);
      runRepository.update.callsFake(async value => Object.assign(run, value));
      messageRepository.getMessage.resolves(null);

      if (metadataAvailable) toolInvocationRepository.getByRunId.resolves([accepted, uncertain, cancelled]);
      else toolInvocationRepository.getByRunId.rejects(new Error('PRIVATE metadata outage'));

      runRecoverySnapshotService.getSnapshot.resolves({
        runId: run.id,
        conversationId: run.conversationId,
        status: 'running',
        latestSequence: 1,
        partialMessage: { messageId: null, contentItems: content },
        resultMessageId: null,
        errorMessage: null,
      });
      chatService.executeEvents.returns((async function*(): AsyncGenerator<LLMExecutionEvent> {
        yield { event: 'message.tool_invocation.updated', toolInvocation: staleAccepted } as LLMExecutionEvent;

        throw new Error('PRIVATE budget continuation failure');
      })());

      await expect(engine.startRun({
        runId: run.id,
        userId: run.userId,
        conversationId: run.conversationId,
        triggerMessageId: run.triggerMessageId,
        model: 'test/model',
        instructions: '',
        trimmedMessageHistory: []
      })).to.be.rejected;

      sinon.assert.calledOnce(messageRepository.save);

      const saved = messageRepository.save.firstCall.args[0];

      expect(saved.content).to.deep.equal(metadataAvailable
        ? [toToolInvocationContentItem(accepted), content[1], toToolInvocationContentItem(uncertain), toToolInvocationContentItem(cancelled)]
        : content);
      expect(JSON.stringify(saved.content)).not.to.include('PRIVATE');
      expect(run.status).to.equal('failed');
      const events = runEventBus.publish.getCalls().map(call => call.args[0]);

      expect(events.find(event => event.type === 'run.failed')?.payload).to.include({ resultMessageId: saved.id });
      expect(events.some(event => event.type === 'message.completed')).to.equal(false);
    });
  }

  for (const failurePath of ["exception", "error-event", "missing-final-message"] as const) {
    it(`preserves completed image results in failed history after ${failurePath}`, async () => {
      const run: Run = {
        id: "run-1",
        conversationId: "conversation-1",
        triggerMessageId: "message-1",
        userId: "user-1",
        status: "queued",
        engineType: "native",
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const content: ContentItem[] = [
        {
          type: "tool_invocation",
          toolInvocationId: "ti-image",
          toolId: "images",
          functionName: "edit_image",
          status: "completed",
        }
      ];

      runRepository.getById.resolves(run);
      runRepository.update.callsFake(async value => value);
      messageRepository.getMessage.resolves(null);
      runRecoverySnapshotService.getSnapshot.resolves({
        runId: run.id,
        conversationId: run.conversationId,
        status: "running",
        latestSequence: 1,
        partialMessage: { messageId: null, contentItems: content },
        resultMessageId: null,
        errorMessage: null,
      });
      chatService.executeEvents.callsFake(() => (async function*() {
        yield {
          event: "message.tool_invocation.updated",
          type: "message.tool_invocation.updated",
          toolInvocation: content[0]
        } as LLMExecutionEvent;

        if (failurePath === "exception")
          throw new Error("PRIVATE continuation failure");

        if (failurePath === "error-event")
          yield {
            event: "error",
            type: "error",
            error: "PRIVATE continuation failure",
          } as LLMExecutionEvent;
      })());

      try {
        await engine.startRun({
          runId: run.id,
          userId: run.userId,
          conversationId: run.conversationId,
          triggerMessageId: "message-1",
          model: "gpt-6-astra",
          instructions: "Be helpful",
          trimmedMessageHistory: [],
        });
      } catch (error) {
        expect(failurePath).not.to.equal("missing-final-message");
        expect(String(error)).not.to.include("PRIVATE");
      }

      sinon.assert.calledOnce(messageRepository.save);

      const saved = messageRepository.save.firstCall.args[0];

      expect(saved.content).to.deep.equal(content);
      expect(saved.conversationId).to.equal(run.conversationId);
      expect(run.resultMessageId).to.equal(saved.id);
      expect(run.status).to.equal("failed");

      const terminal = runEventRepository.append.getCalls().map(call => call.args[0])
        .find(event => event.type === "run.failed");

      expect(terminal?.payload).to.include({ resultMessageId: saved.id, code: "ai_execution_failed" });
      expect(JSON.stringify(terminal)).not.to.include("PRIVATE");
      sinon.assert.calledOnce(chatService.executeEvents);
      sinon.assert.notCalled(conversationResponseNotificationService.notifyCompletedResponse);
    });
  }

  it("fails runs that exceed the configured execution timeout", async () => {
    const clock = sinon.useFakeTimers();

    try {
      configService.getOptionalNumber
        .withArgs("queues.registry.runs.execution.maxDurationMs")
        .returns(50);

      const queuedRun = {
        id: "run-1",
        conversationId: "conversation-1",
        triggerMessageId: "message-1",
        userId: "user-1",
        status: "queued",
        engineType: "native",
        createdAt: new Date("2026-03-23T00:00:00Z"),
        updatedAt: new Date("2026-03-23T00:00:00Z"),
      } as any;
      const runningRun = {
        ...queuedRun,
        status: "running",
        updatedAt: new Date("2026-03-23T00:00:01Z"),
      } as any;

      let getByIdCall = 0;

      runRepository.getById.callsFake(async () => {
        getByIdCall += 1;

        return getByIdCall === 1 ? queuedRun : runningRun;
      });
      runRepository.update.callsFake(async (value) => value);
      chatService.executeEvents.callsFake(({ abortSignal }: any) => {
        return (async function*() {
          while (!abortSignal?.aborted) {
            await new Promise((resolve) => setTimeout(resolve, 5));
          }

          yield* [] as any[];

          throw new Error(String(abortSignal.reason || "run_execution_timeout"));
        })() as any;
      });
      runEventSequenceGenerator.next.onFirstCall().resolves(1);

      const runPromise = engine.startRun({
        runId: "run-1",
        userId: "user-1",
        conversationId: "conversation-1",
        triggerMessageId: "message-1",
        model: "gpt-4.1",
        instructions: "Be helpful",
        trimmedMessageHistory: [],
      });

      await clock.tickAsync(100);
      await runPromise;

      sinon.assert.calledTwice(runRepository.update);

      const failedRun = runRepository.update.getCall(1).args[0] as any;

      expect(failedRun.status).to.equal("failed");
      expect(failedRun.errorMessage).to.equal("The model provider did not respond in time. Please try again.");
      expect(failedRun.errorCode).to.equal("provider_timeout");
      expect(failedRun.errorRetryable).to.equal(true);
      sinon.assert.calledWith(
        metricsService.incrementCounter,
        "runs_timed_out_total",
        1,
        sinon.match.object,
      );
      sinon.assert.calledOnce(runEventRepository.append);

      const failedEvent = runEventRepository.append.getCall(0).args[0] as any;

      expect(failedEvent.type).to.equal("run.failed");
      expect(failedEvent.payload).to.include({
        code: "provider_timeout",
        retryable: true,
      });
    } finally {
      clock.restore();
    }
  });

  it("classifies provider error events without publishing their raw payload", async () => {
    const queuedRun = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;
    const runningRun = { ...queuedRun, status: "running" } as any;

    runRepository.getById.onFirstCall().resolves(queuedRun);
    runRepository.getById.onSecondCall().resolves(runningRun);
    runRepository.getById.onThirdCall().resolves(runningRun);
    runRepository.update.callsFake(async (value) => value);
    runEventSequenceGenerator.next.resolves(1);
    chatService.executeEvents.returns(
      (async function*() {
        yield {
          event: "error",
          type: "error",
          error: "private provider response payload",
        };
      })() as any,
    );

    let thrown: unknown;

    try {
      await engine.startRun({
        runId: "run-1",
        userId: "user-1",
        conversationId: "conversation-1",
        triggerMessageId: "message-1",
        model: "gpt-4.1",
        instructions: "Be helpful",
        trimmedMessageHistory: [],
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).to.exist;
    expect((thrown as Error).message).not.to.contain("private provider response payload");
    sinon.assert.calledOnce(runEventRepository.append);

    const event = runEventRepository.append.firstCall.args[0] as RunEvent;

    expect(event.type).to.equal("run.failed");
    expect(JSON.stringify(event.payload)).not.to.contain("private provider response payload");
    expect(event.payload).to.deep.include({
      code: "ai_execution_failed",
      retryable: true,
    });
  });

  it("does not enforce an execution timeout when maxDurationMs is not configured", async () => {
    const clock = sinon.useFakeTimers();

    try {
      const queuedRun = {
        id: "run-1",
        conversationId: "conversation-1",
        triggerMessageId: "message-1",
        userId: "user-1",
        status: "queued",
        engineType: "native",
        createdAt: new Date("2026-03-23T00:00:00Z"),
        updatedAt: new Date("2026-03-23T00:00:00Z"),
      } as any;
      const runningRun = {
        ...queuedRun,
        status: "running",
        updatedAt: new Date("2026-03-23T00:00:01Z"),
      } as any;

      let getByIdCall = 0;

      runRepository.getById.callsFake(async () => {
        getByIdCall += 1;

        return getByIdCall === 1 ? queuedRun : runningRun;
      });
      runRepository.update.callsFake(async (value) => value);
      messageRepository.getMessage.resolves(null);
      chatService.executeEvents.callsFake(() => {
        return (async function*() {
          await new Promise((resolve) => setTimeout(resolve, 5_000));

          yield {
            event: "message.completed",
            message: {
              role: "assistant",
              content: [{ type: "text", text: "Hello" }],
              conversationId: "conversation-1",
            },
          };
        })() as any;
      });
      messageRepository.save.callsFake(async (message) => message);
      runEventSequenceGenerator.next.onCall(0).resolves(1);
      runEventSequenceGenerator.next.onCall(1).resolves(2);

      const runPromise = engine.startRun({
        runId: "run-1",
        userId: "user-1",
        conversationId: "conversation-1",
        triggerMessageId: "message-1",
        model: "gpt-4.1",
        instructions: "Be helpful",
        trimmedMessageHistory: [],
      });

      await clock.tickAsync(10_000);
      await runPromise;

      sinon.assert.calledTwice(runRepository.update);

      const completedRun = runRepository.update.getCall(1).args[0] as any;

      expect(completedRun.status).to.equal("completed");
      sinon.assert.neverCalledWith(
        metricsService.incrementCounter,
        "runs_timed_out_total",
        sinon.match.any,
        sinon.match.any,
      );
    } finally {
      clock.restore();
    }
  });

  it("publishes streaming deltas without waiting for deferred projection updates", async () => {
    const queuedRun = {
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date("2026-03-23T00:00:00Z"),
      updatedAt: new Date("2026-03-23T00:00:00Z"),
    } as any;
    const runningRun = {
      ...queuedRun,
      status: "running",
      updatedAt: new Date("2026-03-23T00:00:01Z"),
    } as any;

    let getByIdCall = 0;

    runRepository.getById.callsFake(async () => {
      getByIdCall += 1;

      return getByIdCall === 1 ? queuedRun : runningRun;
    });
    runRepository.update.callsFake(async (value) => value);

    const releaseStream = createDeferred<void>();

    chatService.executeEvents.callsFake(() => {
      return (async function*() {
        yield { event: "message.delta", delta: "Hel" };

        await releaseStream.promise;

        yield {
          event: "message.completed",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Hello" }],
            conversationId: "conversation-1",
          },
        };
      })() as any;
    });

    const deferredProjection = createDeferred<void>();

    runRecoveryProjectionService.applyEvent.onFirstCall().returns(deferredProjection.promise);
    runRecoveryProjectionService.applyEvent.onSecondCall().resolves();
    runRecoveryProjectionService.applyEvent.onThirdCall().resolves();

    runEventSequenceGenerator.next.onCall(0).resolves(1);
    runEventSequenceGenerator.next.onCall(1).resolves(2);
    runEventSequenceGenerator.next.onCall(2).resolves(3);
    messageRepository.getMessage.onFirstCall().resolves(null);
    messageRepository.save.resolves();

    const runPromise = engine.startRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      model: "gpt-4.1",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });

    await new Promise<void>((resolve, reject) => {
      const startedAt = Date.now();

      const check = () => {
        if (
          runEventRepository.appendMany.calledOnce &&
          runEventBus.publish.calledOnce &&
          runRecoveryProjectionService.applyEvent.calledOnce
        ) {
          resolve();

          return;
        }

        if (Date.now() - startedAt > 1_000) {
          reject(new Error("Timed out waiting for the streaming delta to flush"));

          return;
        }

        setTimeout(check, 0);
      };

      check();
    });

    sinon.assert.calledOnce(runEventRepository.appendMany);
    sinon.assert.calledOnce(runEventBus.publish);
    sinon.assert.calledOnce(runRecoveryProjectionService.applyEvent);

    releaseStream.resolve();
    deferredProjection.resolve();

    await runPromise;
  });
});
