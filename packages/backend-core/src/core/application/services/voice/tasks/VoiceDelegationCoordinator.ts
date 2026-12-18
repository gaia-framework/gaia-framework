import { firstVoiceHandoff, siblingHandoffsWithinCaption } from '../review/VoiceFirstHandoff.js';
import { VoiceToolPlanningShadow } from '../review/VoiceToolPlanningShadow.js';
import type { VoiceRunAdmission } from '../runs/VoiceRunAdmission.js';
import type { ConfigService } from '@gaia-framework/config';
import { VoiceReviewDecisionService } from '../review/VoiceReviewDecisionService.js';
import { VoiceTaskResultDelivery } from './VoiceTaskResultDelivery.js';
import { VoiceReviewPreparation } from '../review/VoiceReviewPreparation.js';
import type { VoicePreparedReview } from '../review/VoiceReviewContract.js';
import { VoiceIntentValidationError } from '../../../../domain/errors/VoiceIntentValidationError.js';
import { continuationEntries, continuationSource, continuationTaskIds, readbackCorrectionSource } from '../intake/VoiceDelegationContinuation.js';
import { measureLatency, observeLatency } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { inject, injectable, optional } from 'inversify';
import { randomUUID } from 'node:crypto';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { VoiceDelegationRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { MessageRepository } from '../../../../domain/ports/repositories/conversations/MessageRepository.js';
import type { RunAppService } from '../../runs/RunAppService.js';
import type { VoiceTaskDispatchService } from './VoiceTaskDispatchService.js';
import type { VoiceDelegationSession, PersistedVoiceInput } from './VoiceDelegationSession.js';
import type { RunEventBus } from '../../../../domain/services/runs/RunEventBus.js';
import type { VoiceTextPolicy } from '../../../../domain/ports/speech/VoiceTextPolicy.js';
import { VoiceTaskIntentResolver, type VoiceTaskIntent } from '../review/VoiceTaskIntentResolver.js';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { classifyAIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import { VoiceStateConflictError } from '../../../../domain/errors/VoiceStateConflictError.js';
import type { VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { Message } from '../../../../domain/models/messages/Message.js';
import { VoiceTaskTransitionService } from './VoiceTaskTransitionService.js';
import { admissionEntries, captureAdmissionEvidence, nextReviewSpan, spanIsCurrent, userEvidenceFingerprint } from '../review/VoiceReviewInput.js';
import { publicRequest, requestModelContext } from '../session/VoiceRequestContext.js';
import type { VoiceRequestCommand } from '../../../../domain/models/voice/VoiceRequestContext.js';
import { VoiceInputService } from '../intake/VoiceInputService.js';
import { pendingRequestRecords } from '../session/VoiceRequestContext.js';

const INPUT_SETTLE_MS = 400;
const STREAM_QUIET_MS = 1_000;
const MAX_RETRY_WAIT_MS = 2_400;

function hasPendingApproval(tasks: VoicePreparedReview['tasks']): boolean {
  return tasks.some(task => task.pendingApproval?.status === 'pending'
    || task.childPendingApprovals?.some(child => child.approval.status === 'pending'));
}

function retryableInterpretation(review: VoicePreparedReview, reason: string): boolean {
  if (reason === 'voice_intent_invalid_schema' || reason === 'voice_decision_source_mismatch') {
    // Never apply a mixed proposal or a decision for the wrong offer. Request
    // one fresh interpretation under the same lease and revalidate it in full.
    return hasPendingApproval(review.tasks);
  }

  return ['voice_evidence_id_mismatch', 'voice_evidence_prefix_mismatch', 'voice_evidence_consumption_empty'].includes(reason);
}

interface DelegationConnection {
  session: VoiceDelegationSession;
  shadow?: VoiceToolPlanningShadow;
  recovering?: boolean;
  timer?: ReturnType<typeof setTimeout>;
  inputReviewTimer?: boolean;
  scheduledRevision?: number;
  reviewQueuedAt?: number;
  reviewBatchQueuedAt?: number;
  lastUserInput?: PersistedVoiceInput;
  pendingProviderHandoff?: boolean;
  intake?: {
    revision: number;
    controller: AbortController;
    refreshOnInputChange: boolean;
    initialHandoffSpan?: VoiceDelegationRecord['inputSpan'];
    userCaptionTailIndex?: number;
    readback?: boolean;
    reviewId: string;
    blockedApproval: boolean;
  };
  processing: boolean;
  reviewedRevision: number;
  unsubscribers: Map<string, () => void>;
  presenting: Set<string>;
  pendingPresentations: Set<string>;
  latestTypedInput?: { messageId: string; revision: number };
  failures: number;
  pendingInput?: boolean;
  captionRetry?: { reviewId: string; firstAt: number; changedAt: number; revision: number; siblings?: string[] };
  reviewLeaseOwner?: string;
  reviewLeaseWaitStartedAt?: number;
  requestPoll?: ReturnType<typeof setInterval>;
}

function hasLaterUserCaption(session: VoiceDelegationSession, tailIndex?: number): boolean {
  return tailIndex !== undefined && session.entries().some(entry => entry.epoch === session.identity.epoch
    && entry.index > tailIndex && entry.speaker === 'user' && entry.text.trim());
}

@injectable()
export class VoiceDelegationCoordinator {
  private readonly connections = new Map<string, DelegationConnection>();
  private readonly transitions: VoiceTaskTransitionService;

  constructor(
    @inject(CoreTypes.VoiceSessionRepository) private readonly repository: VoiceSessionRepository,
    @inject(CoreTypes.VoiceTaskDispatchService) private readonly dispatches: VoiceTaskDispatchService,
    @inject(CoreTypes.RunAppService) private readonly runs: RunAppService,
    @inject(CoreTypes.RunEventBus) private readonly events: RunEventBus,
    @inject(CoreTypes.MessageRepository) private readonly messages: MessageRepository,
    @inject(CoreTypes.VoiceTextPolicy) private readonly text: VoiceTextPolicy,
    @inject(CoreTypes.VoiceTaskIntentResolver) private readonly intent: VoiceTaskIntentResolver,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.VoiceReviewDecisionService) private readonly decisions: VoiceReviewDecisionService,
    @inject(CoreTypes.VoiceTaskResultDelivery) private readonly delivery: VoiceTaskResultDelivery,
    @inject(CoreTypes.VoiceReviewPreparation) private readonly preparation: VoiceReviewPreparation,
    @inject(CoreTypes.VoiceInputService) @optional() private readonly inputs?: VoiceInputService,
    @inject(CoreTypes.ConfigService) @optional() private readonly config?: ConfigService,
    @inject(CoreTypes.VoiceRunAdmission) @optional() private readonly admission?: Pick<VoiceRunAdmission, 'decideFirstTool'>
  ) {
    this.transitions = new VoiceTaskTransitionService(repository, runs);
  }

  async attach(session: VoiceDelegationSession): Promise<void> {
    const previous = this.connections.get(session.identity.sessionId);

    if (previous)
      this.release(previous);

    const state: DelegationConnection = {
      session,
      processing: false,
      reviewedRevision: -1,
      unsubscribers: new Map(),
      presenting: new Set(),
      pendingPresentations: new Set(),
      failures: 0
    };
    this.connections.set(session.identity.sessionId, state);

    // HTTP answers may reach another API owner before a Run/event subscription exists.
    // Poll durable work, never invoke a model for an idle unresolved request.
    state.requestPoll = setInterval(() => {
      if (!state.processing && !state.timer)
        this.schedule(state, 0);
    }, 2000);
    state.requestPoll.unref();

    const records = await this.records(session);

    if (session.identity.epoch === 1 && !records.length && this.admission?.decideFirstTool
      && this.config?.getOptionalBoolean('voiceMedia.speculativeToolPlanningShadow') === true
      && this.config.getOptionalBoolean('voiceMedia.singleDecisionTools') === true) {
      state.shadow = new VoiceToolPlanningShadow(this.admission.decideFirstTool.bind(this.admission), this.logger);
    }

    if (session.identity.epoch > 1)
      await this.restoreTaskContext(session, records);

    for (const record of records) {
      if (record.status === 'dispatched' || ['completed', 'failed'].includes(record.status) && record.triggerMessageId
        && (!record.requestContext || record.runAdmitted === true))
        await this.watch(state, record);
    }

    this.schedule(state);
  }

  /** Reserved delegation IDs are not Runs. Only expose admitted work to client task cards. */
  async readTasks(records: VoiceDelegationRecord[], userId: string) {
    const unique = [
      ...new Map(records.filter(record => record.runAdmitted !== false).map(record => [record.runId, record])).values()
    ];
    const tasks: Array<{
      taskId: string;
      runId: string;
      status: string;
      contextRevision: number
    }> = [];

    for (let index = 0;index < unique.length;index += 8) {
      const batch = await Promise.all(unique.slice(index, index + 8).map(async record => {
        const run = await this.runs.getRun(record.runId, userId);

        return run ? {
          taskId: record.taskId ?? record.id,
          runId: run.id,
          status: run.status,
          contextRevision: record.contextRevision
        } : undefined;
      }));
      tasks.push(...batch.filter(task => task !== undefined));
    }

    return tasks;
  }

  private async restoreTaskContext(session: VoiceDelegationSession, records: VoiceDelegationRecord[]): Promise<void> {
    const requests = requestModelContext(records, session.entries());

    for (const request of requests)
      session.context(
        'thinking',
        this.text.truncate(
          JSON.stringify({
            restoredRequest: {
              id: request.id,
              state: request.state,
              summary: request.summary,
              question: request.question
            },
            instruction: 'This unresolved request is dormant. Do not claim it is working or repeat an earlier uncertain announcement. Relevant fresh input can resolve it.'
          }),
          480
        ),
        null,
        `restore-request:${request.id}:${session.identity.epoch}`
      );

    const active = records.filter(record => record.triggerMessageId && !record.resultDelivered
      && ((record.runAdmitted === true)
        || ['claimed', 'dispatched'].includes(record.status))
      && (!record.requestContext || record.runAdmitted === true || record.status === 'claimed')
      && !['superseded', 'failed'].includes(record.status)).slice(-8);

    if (!active.length)
      return;

    const tasks = await Promise.all(active.map(async record => {
      const trigger = await measureLatency(this.logger, 'dependency.messages.getMessage', {}, () => this.messages.getMessage(record.triggerMessageId!));

      return {
        taskId: record.taskId ?? record.id,
        status: record.status,
        resultAnnouncement: record.delivery ? 'previous_delivery_uncertain' : 'not_submitted',
        request: this.text.truncate(trigger?.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('') ?? '', 40),
        visualInput: trigger?.content.some(item => item.type === 'image') === true
      };
    }));
    session.context(
      'thinking',
      this.text.truncate(
        JSON.stringify({
          restoredGaiaTasks: tasks,
          state: 'These requests remain with GAIA. Prior delivery marked uncertain may already have been spoken; do not repeat it automatically.'
        }),
        480
      ),
      null,
      `task-context:${session.identity.epoch}`
    );
  }

  detach(session: VoiceDelegationSession): void {
    const state = this.connections.get(session.identity.sessionId);

    if (!state || state.session !== session)
      return;

    this.release(state);

    return;
  }

  async recover(record: VoiceSessionRecord): Promise<boolean> {
    if (this.connections.has(record.sessionId))
      return false;

    const entries = await measureLatency(this.logger, 'dependency.repository.entries', {}, () => this.repository.entries(record.sessionId, record.userId));
    const session: VoiceDelegationSession = {
      identity: record,
      contextRevision: record.contextRevision,
      entries: () => entries,
      context: () => { },
      emit: () => { }
    };
    const state: DelegationConnection = {
      session,
      recovering: true,
      processing: false,
      reviewedRevision: -1,
      unsubscribers: new Map(),
      presenting: new Set(),
      pendingPresentations: new Set(),
      failures: 0
    };
    this.connections.set(record.sessionId, state);

    try {
      await this.process(state);

      for (const task of await this.records(session))
        if (['dispatched', 'completed', 'failed'].includes(task.status)
          && (!task.requestContext
            || task.runAdmitted === true))
          await this.present(state, task.id);

      return true;
    } finally {
      this.release(state);
    }
  }

  private release(state: DelegationConnection): void {
    state.shadow?.close();
    if (state.timer)
      clearTimeout(state.timer);
    if (state.requestPoll)
      clearInterval(state.requestPoll);

    state.intake?.controller.abort();

    for (const unsubscribe of state.unsubscribers.values())
      unsubscribe();

    if (this.connections.get(state.session.identity.sessionId) === state)
      this.connections.delete(state.session.identity.sessionId);
  }

  async created(session: VoiceDelegationSession, providerId: string, offsetMs: number): Promise<void> {
    const connection = this.connections.get(session.identity.sessionId);
    if (connection?.session === session) connection.shadow?.handoff();

    return measureLatency(this.logger, 'voice.delegation.claim', { sessionId: session.identity.sessionId, epoch: session.identity.epoch }, async () => {
      if (await measureLatency(this.logger, 'dependency.repository.claimDelegation', {}, () => this.repository.claimDelegation(session.identity, this.newRecord(session, providerId, offsetMs)))) {
        const state = this.connections.get(session.identity.sessionId);

        if (state) {
          state.pendingInput = true;
          state.pendingProviderHandoff = true;
          if (state.intake?.readback) state.intake.controller.abort('provider_handoff');
        }

        await this.contextChanged(session);
      }

    });
  }

  private newRecord(session: VoiceDelegationSession, providerId: string, offsetMs = 0): VoiceDelegationRecord {
    return {
      id: randomUUID(),
      taskId: randomUUID(),
      taskRevision: 1,
      revision: 0,

      intentReviewProfile: session.identity.intentReviewProfile,

      reviewScope: providerId.startsWith('gaia-context:') ? 'existing_work' as const
        : providerId.startsWith('gaia-request:') ? 'addressed_answer' as const : 'delegated_request' as const,
      requestReviewPending: false,
      sessionId: session.identity.sessionId,
      epoch: session.identity.epoch,
      providerDelegationId: providerId,
      createdAt: Date.now(),
      offsetMs,
      contextRevision: session.contextRevision,
      status: 'awaiting_context',
      runId: randomUUID(),
      runAdmitted: false,
      resultDelivered: false
    };
  }

  async contextChanged(session: VoiceDelegationSession, persistedInput?: PersistedVoiceInput): Promise<void> {
    const state = this.connections.get(session.identity.sessionId);

    if (state?.session !== session)
      return;

    const revision = session.contextRevision;
    const previous = state.lastUserInput;
    const fresh = persistedInput?.revision === revision && previous?.revision !== revision;
    if (fresh) {
      state.lastUserInput = persistedInput;
      state.shadow?.observe(session);
    }

    if (state.captionRetry && state.captionRetry.revision !== revision) {
      state.captionRetry.changedAt = performance.now();
      state.captionRetry.revision = revision;
    }

    const intake = state.intake;
    if (intake && intake.revision !== revision && (intake.refreshOnInputChange
      || (intake.initialHandoffSpan && !spanIsCurrent(intake.initialHandoffSpan, session.entries(), true))
      || hasLaterUserCaption(session, intake.userCaptionTailIndex))) {
      // Some providers finalize only one or two words at a time. Once an
      // in-flight review has been overtaken by that stream, let it settle
      // before retrying. A normal first handoff still uses the short window.
      const streaming = fresh && previous && persistedInput.receivedAtMonotonic - previous.receivedAtMonotonic < STREAM_QUIET_MS;
      if (!intake.readback && (intake.blockedApproval || streaming) && state.captionRetry?.reviewId !== intake.reviewId) {
        const now = performance.now();
        state.captionRetry = { reviewId: intake.reviewId, firstAt: now, changedAt: now, revision };
      }
      state.pendingInput = true;
      intake.controller.abort('input_changed');
    }

    const settledHandoff = state.pendingProviderHandoff && state.lastUserInput?.revision === revision
      && !state.recovering && !state.captionRetry && !state.failures;
    if (!state.processing && (!state.timer || (state.inputReviewTimer && settledHandoff))
      && (state.pendingInput || state.reviewedRevision < session.contextRevision)) {
      // Persistence time already counts toward settling this exact input revision.
      this.scheduleInputReview(state, persistedInput);
    }

    return;
  }

  async typedInput(session: VoiceDelegationSession, input: Message, commandId: string): Promise<void> {
    const messageId = input.id!;
    session.emit('message.persisted', {
      messageId,
      role: 'user',
      content: input.content,
      provenance: 'typed'
    });
    // The command acknowledgment confirms saved text; only reviewed decisions should prompt speech.
    if (input.content.some(item => item.type === 'image')) {
      session.context(
        'thinking',
        this.text.truncate(JSON.stringify({
          userMessageId: messageId,
          visualContext: 'The images were received successfully. Your backend is analyzing them; findings are pending. Do not ask the user to resend or claim the images are missing. Describe them only after the task result arrives.'
        }), 480),
        null,
        commandId
      );
    }
    const record = { ...this.newRecord(session, `gaia-text:${commandId}`), triggerMessageId: messageId };
    const state = this.connections.get(session.identity.sessionId);

    if (state) {
      state.shadow?.close();
      state.latestTypedInput = { messageId, revision: session.contextRevision };
      state.pendingInput = true;
    }
    if (await measureLatency(this.logger, 'dependency.repository.claimDelegation', {}, () => this.repository.claimDelegation(session.identity, record))) {
      if (input.content.some(item => item.type === 'image'))
        await this.announceImageReceipt(session, input, record);

      await this.contextChanged(session);
    }
  }

  private async announceImageReceipt(
    session: VoiceDelegationSession,
    input: Message,
    record: VoiceDelegationRecord
  ): Promise<void> {
    const receipt = {
      messageId: input.id!,
      commandId: `image-receipt:${input.id!}`,
      epoch: session.identity.epoch,
      acceptedAt: input.timestamp ? new Date(input.timestamp).getTime() : Date.now(),
      attemptedAt: Date.now()
    };

    if (!await measureLatency(this.logger, 'dependency.repository.claimImageReceipt', {}, () => this.repository.claimImageReceipt(session.identity, record.id, receipt)))
      return;

    session.imageReceipt?.(receipt);
    session.context('commentary', 'Your image has been received.', null, receipt.commandId);
  }

  async acknowledged(session: VoiceDelegationSession, commandId: string): Promise<void> {
    await measureLatency(this.logger, 'dependency.repository.acknowledgeDelegation', {}, () => this.repository.acknowledgeDelegation(session.identity, commandId));
    const state = this.connections.get(session.identity.sessionId);
    if (state?.session === session && commandId.startsWith('result:')) {
      state.pendingInput = true;
      await this.contextChanged(session);
    }
  }

  async enqueueTaskClarification(
    identity: VoiceSessionRecord,
    input: Message,
    target: { taskId: string; holdId: string },
    commandId: string
  ): Promise<void> {
    const local = this.connections.get(identity.sessionId);
    const session = local?.session ?? {
      identity,
      contextRevision: identity.contextRevision,
      entries: () => [],
      context() { },
      emit() { }
    };
    const record = {
      ...this.newRecord(session, `gaia-text:${commandId}`),
      triggerMessageId: input.id!,
      clarificationTarget: target,
      requestReviewPending: true
    };

    await measureLatency(this.logger, 'dependency.repository.claimDelegation', {}, () => this.repository.claimDelegation(identity, record));

    if (local) {
      local.pendingInput = true;
      this.schedule(local);
    }
    else void this.recover(identity).catch(error => {
      this.logger.warn('Voice addressed task recovery deferred', {
        sessionId: identity.sessionId,
        taskId: target.taskId,
        errorType: error instanceof Error ? error.name : 'unknown'
      });
    });

    const task = await measureLatency(this.logger, 'dependency.repository.taskControl', {}, () => this.repository.taskControl(identity.sessionId, identity.userId, target.taskId));

    if (task)
      await this.runs.notifyVoiceTaskInput(task.runId, identity.userId);
  }

  async requestCommand(identity: VoiceSessionRecord, requestId: string, command: VoiceRequestCommand) {
    const local = this.connections.get(identity.sessionId);
    const session = local?.session ?? {
      identity,
      contextRevision: identity.contextRevision,
      entries: () => [],
      context() { },
      emit() { }
    };
    const record = this.newRecord(session, `gaia-request:${command.commandId}`);
    record.requestCommand = {
      ...command,
      outcome: {
        id: requestId,
        revision: command.expectedRevision,
        state: 'collecting',
        summary: ''
      }
    };
    const committed = await measureLatency(this.logger, 'dependency.repository.commitRequestCommand', {}, () => this.repository.commitRequestCommand(identity, requestId, record));

    if (local) {
      local.pendingInput = true;
      this.schedule(local);
    }
    else if (committed.requestReviewPending)
      void this.recover(identity).catch(error => {
        this.logger.warn('Voice addressed request recovery deferred', {
          sessionId: identity.sessionId,
          requestId,
          errorType: error instanceof Error ? error.name : 'unknown'
        });
      });

    session.emit('voice.request.updated', { request: committed.requestCommand!.outcome });

    return { status: 'accepted' as const, request: committed.requestCommand!.outcome };
  }

  private scheduleInputReview(state: DelegationConnection, input?: PersistedVoiceInput): void {
    // A handoff can arrive well after the final caption, or while its readback review is unwinding.
    // Credit only time spent settling the exact revision that is still current.
    const observed = input ?? (state.pendingProviderHandoff && !state.recovering && !state.captionRetry && !state.failures
      ? state.lastUserInput : undefined);
    const elapsed = observed?.revision === state.session.contextRevision
      ? Math.max(0, performance.now() - observed.receivedAtMonotonic) : 0;
    this.schedule(state, Math.max(0, INPUT_SETTLE_MS - elapsed), true);
  }

  private schedule(state: DelegationConnection, delayMs = INPUT_SETTLE_MS, inputReview = false): void {
    if (this.connections.get(state.session.identity.sessionId) !== state)
      return;
    if (state.timer)
      clearTimeout(state.timer);

    state.reviewQueuedAt ??= performance.now();
    state.inputReviewTimer = inputReview;
    state.scheduledRevision = state.session.contextRevision;
    const timerScheduledAt = performance.now();
    state.timer = setTimeout(() => {
      observeLatency(this.logger, 'voice.review.schedule', {
        sessionId: state.session.identity.sessionId,
        contextRevision: state.scheduledRevision,
        requestedDelayMs: delayMs,
        timerWaitMs: performance.now() - timerScheduledAt,
        totalWaitMs: performance.now() - (state.reviewQueuedAt ?? timerScheduledAt),
        busy: state.processing
      });
      state.timer = undefined;
      void this.process(state).catch(error => {
        if (error instanceof VoiceStateConflictError) {
          if (error.reason === 'task_revision')
            this.schedule(state);

          return;
        }

        if (++state.failures <= 5)
          this.schedule(state, Math.min(30_000, 1000 * 2 ** state.failures));

        const failure = classifyAIExecutionFailure(error);
        this.logger.error('Voice task reconciliation failed', {
          sessionId: state.session.identity.sessionId,
          code: failure.code,
          category: failure.category,
          errorType: error instanceof Error ? error.name : typeof error,
          frames: error instanceof Error ? error.stack?.split('\n').slice(1, 5).join('\n') : undefined
        });
        state.session.emit('voice.error', {
          code: 'voice_delegation_failed',
          message: 'GAIA could not reconcile this task. Its earlier arguments remain blocked.',
          fatal: false
        });
      });
    }, delayMs);
  }

  private records(session: VoiceDelegationSession) {
    return this.repository.delegations(session.identity.sessionId, session.identity.userId);
  }

  private async process(state: DelegationConnection): Promise<void> {
    if (state.processing) {
      this.schedule(state);

      return;
    }

    state.processing = true;
    state.pendingInput = false;
    state.pendingProviderHandoff = false;
    const processingRevision = state.session.contextRevision;
    let renewal: ReturnType<typeof setInterval> | undefined;
    let pendingRenewal: Promise<void> | undefined;
    let completed = false;

    try {
      const session = state.session;

      const owner = randomUUID();

      if (!await measureLatency(this.logger, 'dependency.repository.leaseReview', {}, () => this.repository.leaseReview(session.identity, owner, Date.now()))) {
        if (state.reviewLeaseWaitStartedAt === undefined) {
          state.reviewLeaseWaitStartedAt = Date.now();
          this.logger.debug('Voice review lease waiting', { sessionId: session.identity.sessionId });
        }

        this.schedule(state, 1000);

        return;
      }

      if (state.reviewLeaseWaitStartedAt !== undefined) {
        this.logger.info('Voice review lease wait completed', {
          sessionId: session.identity.sessionId,
          waitedMs: Date.now() - state.reviewLeaseWaitStartedAt
        });
        state.reviewLeaseWaitStartedAt = undefined;
      }

      state.reviewLeaseOwner = owner;
      renewal = setInterval(() => {
        if (pendingRenewal)
          return;

        pendingRenewal = this.repository.renewReview(session.identity, owner, Date.now()).then(owned => {
          if (!owned) {
            state.intake?.controller.abort('review_lease_lost');
            this.logger.warn('Voice review lease renewal lost ownership', { sessionId: session.identity.sessionId });
          }
        }).catch(() => {
          state.intake?.controller.abort('review_lease_lost');
          this.logger.warn('Voice review lease renewal failed', { sessionId: session.identity.sessionId });
        }).finally(() => {
          pendingRenewal = undefined;
        });
      }, 7500);
      renewal.unref();

      state.reviewBatchQueuedAt = state.reviewQueuedAt ?? performance.now();
      state.reviewQueuedAt = undefined;
      const orderedRecords = await this.records(session);

      await this.queueContinuationReviews(state, orderedRecords);

      // Repository order is unspecified. Within each priority, retry the oldest handoff first.
      orderedRecords.sort((a, b) => Number(!!a.continuation?.readbackEntryId) - Number(!!b.continuation?.readbackEntryId)
        || Number(b.reviewScope === 'delegated_continuation') - Number(a.reviewScope === 'delegated_continuation')
        || (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.id.localeCompare(b.id));

      const deferredHandoffs = new Set<string>();
      for (const record of orderedRecords) {
        if (record.status === 'claimed')
          await this.dispatch(state, record);
        else if ((record.status === 'dispatched')
          && !state.unsubscribers.has(record.runId))
          await this.watch(state, record);
        else if (record.status === 'dispatched' && session.identity.supportsSubagents === true && !state.recovering)
          await this.present(state, record.id);
        else if (record.status === 'awaiting_context') {
          if (state.recovering && !record.requestAnswerTarget
            && !record.clarificationTarget
            && !record.transition
            && !record.terminalReview)
            continue;

          if (deferredHandoffs.has(record.id) || this.awaitingFreshInput(record, session)) {
            continue;
          }

          if (record.transition)
            await this.finishTransition(state, record);
          else {
            const siblings = await this.resolve(state, record, !!record.changedCaptionMessageId && record.reviewScope === 'existing_work');
            siblings?.forEach(id => deferredHandoffs.add(id));
          }

          await this.queueDelegationRemainder(state, record);

          if (record.requestSourceResolution?.applied) {
            const source = (await this.records(session)).find(item => item.id === record.requestSourceResolution!.requestId);

            if (source?.requestContext)
              session.emit('voice.request.updated', { request: publicRequest(source) });
          }

        }
      }

      const records = await this.records(session);

      await this.queueContinuationReviews(state, records);

      if (!state.recovering && (await this.hasReviewableInput(session))
        && !records.some(record => record.status === 'awaiting_context'
          && (record.awaitingInputRevision !== session.contextRevision))) {
        // A correction need not cause another provider delegation. Review coalesced user context.
        const span = nextReviewSpan(session.entries(), records);
        const review = this.newRecord(session, `gaia-context:${session.contextRevision}${span ? `:${span.entryId}:${span.start}` : ''}`);

        if (await measureLatency(this.logger, 'dependency.repository.claimDelegation', {}, () => this.repository.claimDelegation(session.identity, review)))
          await this.resolve(state, review, true);
      }

      state.reviewedRevision = processingRevision;
      state.failures = 0;
      completed = true;
    } finally {
      if (renewal)
        clearInterval(renewal);

      // Clearing the interval does not finish a renewal already waiting on the database.
      await pendingRenewal;

      if (state.reviewLeaseOwner) {
        await this.repository.releaseReview(state.session.identity.sessionId, state.reviewLeaseOwner).catch(() => {
          this.logger.warn('Voice review lease release deferred to expiry', { sessionId: state.session.identity.sessionId });
        });

        state.reviewLeaseOwner = undefined;
      }

      state.processing = false;
      const saved = await measureLatency(this.logger, 'dependency.repository.find', {}, () => this.repository.find(state.session.identity.sessionId, state.session.identity.userId));

      if (saved?.status === 'closed' || saved?.status === 'disconnected')
        this.release(state);
      else if (completed
        && (state.pendingInput || state.session.contextRevision > processingRevision
          || await this.hasReviewableInput(state.session)))
        this.scheduleInputReview(state);
    }
  }

  private async hasReviewableInput(session: VoiceDelegationSession): Promise<boolean> {
    const records = await this.records(session);

    if (!await this.hasControlTargets(session, records))
      return false;

    return !records.some(record => record.status === 'awaiting_context' && this.awaitingFreshInput(record, session))
      && !!nextReviewSpan(session.entries(), records);
  }

  private awaitingFreshInput(record: VoiceDelegationRecord, session: VoiceDelegationSession): boolean {
    return record.awaitingInputRevision === session.contextRevision || (!!record.awaitingUserEvidenceFingerprint) && record.awaitingUserEvidenceFingerprint === userEvidenceFingerprint(record.continuation
      ? continuationEntries(session.entries(), record.continuation, session.identity.epoch) : session.entries());
  }

  private async hasControlTargets(session: VoiceDelegationSession, records: VoiceDelegationRecord[]): Promise<boolean> {
    if (pendingRequestRecords(records).length || records.some(record => record.status === 'claimed'))
      return true;

    for (const record of this.currentTaskRecords(records)) {
      const authority = await measureLatency(this.logger, 'dependency.repository.taskControl', {}, () => this.repository.taskControl(session.identity.sessionId, session.identity.userId, record.taskId ?? record.id));

      if (authority?.state !== 'cancelled' && (authority?.holds?.length || authority?.hold))
        return true;
      if (record.status !== 'dispatched')
        continue;

      const run = await this.runs.getRun(record.runId, session.identity.userId);

      if (run && ['queued', 'running'].includes(run.status))
        return true;
    }

    return false;
  }

  // A readback correction is a fallback for a missing handoff. Apply the same
  // quiet window on first capture and after interruptions. A real handoff
  // can replace this timer without waiting for the fallback.
  private deferReadbackReview(state: DelegationConnection): boolean {
    if (!state.lastUserInput)
      return false;

    const now = performance.now();
    const remaining = Math.max(
      STREAM_QUIET_MS - (now - state.lastUserInput.receivedAtMonotonic),
      Math.min(STREAM_QUIET_MS, (state.session.pendingHandoffUntil ?? 0) - now),
    );
    if (remaining <= 0)
      return false;

    if (!state.timer)
      this.schedule(state, Math.ceil(remaining), true);

    return true;
  }

  private async queueContinuationReviews(state: DelegationConnection, records: VoiceDelegationRecord[]): Promise<void> {
    const session = state.session;

    if (state.recovering)
      return;

    const readback = readbackCorrectionSource(records, session.entries(), session.identity.epoch);
    for (const record of records) {
      const source = record.id === readback?.delegationId ? readback : continuationSource(record, session.entries(), session.identity.epoch);

      if (!source
        || records.some(item => item.continuation?.delegationId === source.delegationId
          && item.status === 'awaiting_context'))
        continue;

      const entries = continuationEntries(session.entries(), source, session.identity.epoch);
      const span = nextReviewSpan(entries, records, 'delegated_continuation');

      if (!span || source.readbackEntryId && span.start !== 0)
        continue;

      if (source.readbackEntryId && this.deferReadbackReview(state))
        continue;

      const review = this.newRecord(session, `gaia-continuation:${record.id}:${span.entryId}:${span.start}:${entries[0].revision}`);
      review.reviewScope = 'delegated_continuation';
      review.continuation = source;
      if (!source.readbackEntryId) review.sourceProviderDelegationId = record.providerDelegationId;
      review.inputSpan = span;
      review.admissionEvidence = captureAdmissionEvidence(entries);

      if (await measureLatency(this.logger, 'dependency.repository.claimDelegation', {}, () => this.repository.claimDelegation(session.identity, review))) {
        records.push(review);
        state.pendingInput = true;
      }
    }
  }

  private async queueDelegationRemainder(state: DelegationConnection, record: VoiceDelegationRecord): Promise<void> {
    if (record.reviewScope !== 'delegated_request' && !record.terminalReview || !record.admissionEvidence
      || record.tentative
      || record.status === 'awaiting_context')
      return;

    const entries = admissionEntries(state.session.entries(), record.admissionEvidence);
    const span = nextReviewSpan(entries, await this.records(state.session), record.reviewScope);

    if (!span)
      return;

    const source = record.sourceProviderDelegationId ?? record.providerDelegationId;
    const review = this.newRecord(state.session, `gaia-delegated:${source}:${span.entryId}:${span.start}`);
    review.reviewScope = record.reviewScope;
    review.admissionEvidence = record.admissionEvidence;

    if (record.terminalReview) {
      review.terminalReview = record.terminalReview;
      review.requestReviewPending = true;
    }

    review.sourceProviderDelegationId = source;
    review.inputSpan = span;

    if (await measureLatency(this.logger, 'dependency.repository.claimDelegation', {}, () => this.repository.claimDelegation(state.session.identity, review)))
      state.pendingInput = true;
  }

  /** Returns fresh handoff IDs to retry in the next batch if this caption changed during review. */
  private async resolve(state: DelegationConnection, record: VoiceDelegationRecord, reviewOnly = false): Promise<string[] | undefined> {
    return measureLatency(this.logger, 'voice.review', {
      sessionId: state.session.identity.sessionId,
      delegationId: record.id,
      contextRevision: state.session.contextRevision,
      scope: record.reviewScope
    }, async () => {
      const started = performance.now();
      const retry = state.captionRetry;

      // Coalesce revisions before pinning another span, but never starve
      // controls during continuous speech or delay a different review.
      if (retry?.reviewId === record.id) {
        if (started < Math.min(retry.changedAt + STREAM_QUIET_MS, retry.firstAt + MAX_RETRY_WAIT_MS)) {
          state.pendingInput = true;
          return retry.siblings;
        }
        state.captionRetry = undefined;
      }

      const queueMs = Math.round(Math.max(0, started - (state.reviewBatchQueuedAt ?? started)));
      const prepared = await this.preparation.prepare({
        session: state.session,
        reviewLeaseOwner: state.reviewLeaseOwner,
        latestTypedInput: state.latestTypedInput,
        recovering: state.recovering === true
      }, record, reviewOnly, {
        releaseReviewHolds: review => this.releaseReviewHolds(state, review),
        associateResolvedInput: (session, review, records, messageId, revision) =>
          this.associateResolvedInput(state, session, review, records, messageId, revision),
        currentTaskRecords: records => this.currentTaskRecords(records)
      });

      if (prepared.kind !== 'ready')
        return;

      // A real handoff may have committed while preparation was reading the transcript,
      // before there was a model request to abort. Process it first on the next pass.
      if (record.continuation?.readbackEntryId && (state.pendingProviderHandoff || this.deferReadbackReview(state)))
        return;

      const { liveSession, session, revision, capturedEntries, trigger, records, taskRecords, tasks, input } = prepared.review;
      const preparationMs = Math.round(performance.now() - started);
      const modelStarted = performance.now();
      const controller = new AbortController();

      const blockedApproval = record.reviewScope === 'existing_work' && hasPendingApproval(tasks);

      // This review may finish only against the complete captured caption. Cancel promptly
      // when its text changes instead of paying for a decision we already know is stale.
      // A previously reviewed client handoff retains its original boundary. Later actions
      // on that caption go through continuation review with the original task's evidence.
      const freshProviderReview = !record.providerDelegationId.startsWith('gaia-') && record.reviewedContextRevision == null;
      const requireCompleteCaption = (record.providerDelegationId.startsWith('responses:') || freshProviderReview)
        && record.reviewScope === 'delegated_request' && !record.runAdmitted;
      const firstHandoff = state.recovering ? undefined : firstVoiceHandoff(prepared.review);
      // A modifier may arrive in a separate caption while either kind of initial review is running.
      const userCaptionTailIndex = firstHandoff || (requireCompleteCaption && record.inputSpan)
        ? capturedEntries.filter(entry => entry.speaker === 'user' && entry.epoch === record.epoch).at(-1)?.index : undefined;
      state.intake = { revision, controller, userCaptionTailIndex, initialHandoffSpan: requireCompleteCaption ? record.inputSpan : undefined,
        refreshOnInputChange: record.reviewScope === 'existing_work' || !!record.continuation?.readbackEntryId,
        readback: !!record.continuation?.readbackEntryId, reviewId: record.id, blockedApproval };
      const modelSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
      let intent: VoiceTaskIntent;

      try {
        intent = await this.interpretWithRetry(state, prepared.review, controller, modelSignal, () => this.intent.resolve(
          session,
          tasks.filter(task => task.run || taskRecords.some(record => record.runId === task.run?.id
            || record.taskId === task.taskId
            && record.status === 'claimed')),
          input,
          trigger.content.some(item => item.type === 'image'),
          record.providerDelegationId.startsWith('gaia-text:')
          || !!record.requestAnswerTarget,
          modelSignal,
          {
            evidenceId: record.id,
            firstHandoff,
            clarificationTarget: record.clarificationTarget,
            reviewScope: record.reviewScope,
            ...(record.continuation ? { continuationTaskIds: continuationTaskIds(records, record.continuation),
              readbackCorrection: !!record.continuation.readbackEntryId } : {}),
            pendingRequests: requestModelContext(records, capturedEntries, record.requestAnswerTarget?.requestId),
            currentMessageId: trigger.id!,
            currentDecisionText: trigger.content.flatMap(item => item.type === 'text' ? [item.text] : []).join(''),
            requestAnswerTarget: record.requestAnswerTarget
          }
        ));
      } catch (error) {
        if (!controller.signal.aborted) {
          await this.decisions.failed({
            review: prepared.review,
            timing: { started, preparationMs, modelStarted },
            signal: controller.signal
          }, error);

          return;
        }

        // Do not start another review of the same changing caption later in this batch.
        const siblings = controller.signal.reason === 'input_changed' && firstHandoff
          ? this.deferCaptionSiblings(state, prepared.review) : undefined;
        if (controller.signal.reason === 'input_changed') {
          record.inputSpan = undefined;
          record.admissionEvidence = undefined;

          await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));
        }

        this.logger.info('Voice intake cancelled', {
          sessionId: session.identity.sessionId,
          delegationId: record.id,
          messageId: trigger.id,
          contextRevision: revision,
          currentContextRevision: liveSession.contextRevision,
          reason: this.connections.get(session.identity.sessionId) === state ? 'context_changed' : 'connection_changed',
          elapsedMs: Math.round(performance.now() - started)
        });
        if (controller.signal.reason === 'input_changed' && requireCompleteCaption) {
          state.pendingProviderHandoff = true;
          this.scheduleInputReview(state);
        } else {
          this.schedule(state);
        }

        return siblings;
      } finally {
        if (state.intake?.controller === controller)
          state.intake = undefined;
      }

      const review = {
        at: Date.now(),
        messageId: trigger.id!,
        contextRevision: revision,
        action: intent.action,
        classifiedAction: intent.classifiedAction ?? intent.action,
        reason: intent.reason ?? 'classified',
        clarificationKind: intent.clarificationKind,
        requestId: intent.approvalRequestId,
        preparationMs,
        modelMs: Math.round(performance.now() - modelStarted),
        elapsedMs: Math.round(performance.now() - started)
      };
      const approvalDecision = intent.action === 'approve' || intent.action === 'reject'
        || intent.action === 'clarify' && (intent.clarificationKind === 'approval_readback' || intent.clarificationKind === 'approval_selection');
      const currentSpan = () => (!record.inputSpan || spanIsCurrent(record.inputSpan, liveSession.entries(), requireCompleteCaption))
        && !hasLaterUserCaption(liveSession, userCaptionTailIndex);
      const stale = controller.signal.aborted || this.connections.get(session.identity.sessionId) !== state
        || !currentSpan()
        || (record.reviewScope === 'existing_work' || record.continuation?.readbackEntryId || approvalDecision || intent.firstHandoffDecision) && revision !== liveSession.contextRevision;

      this.logger.info('Voice intake review', {
        sessionId: session.identity.sessionId,
        delegationId: record.id,
        epoch: session.identity.epoch,
        currentContextRevision: liveSession.contextRevision,
        outcome: stale ? 'stale_context' : 'resolved',
        ...(record.continuation?.readbackEntryId ? { readbackSourceId: record.continuation.delegationId } : {}),
        pendingApprovalIds: tasks.flatMap(task => [
          ...(task.pendingApproval ? [task.pendingApproval.approvalRequestId] : []),
          ...(task.childPendingApprovals ?? []).map(child => child.approval.approvalRequestId)
        ]),
        queueMs,
        queueProvenance: 'local_ordered_review_batch',
        delegationAgeMs: record.createdAt === undefined ? undefined : Date.now() - record.createdAt,
        ...review
      });

      if (stale) {
        const siblings = firstHandoff ? this.deferCaptionSiblings(state, prepared.review) : undefined;
        if (record.inputSpan) {
          record.inputSpan = undefined;
          record.admissionEvidence = undefined;

          await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));
        }

        this.schedule(state);

        return siblings;
      }

      if (firstHandoff)
        state.shadow?.compare(intent.firstToolProposal, modelStarted);

      const outcome = await this.decisions.apply({
        review: prepared.review,
        intent,
        audit: review,
        timing: { started, preparationMs, modelStarted },
        recovering: state.recovering === true,
        reviewOnly,
        signal: controller.signal
      }, {
        isCurrent: () => this.connections.get(session.identity.sessionId) === state
          && (!intent.firstHandoffDecision || revision === liveSession.contextRevision)
          && currentSpan(),
        releaseReviewHolds: review => this.releaseReviewHolds(state, review),
        present: id => this.present(state, id),
        finishTransition: review => this.finishTransition(state, review),
        dispatch: review => this.dispatch(state, review)
      });

      if (outcome === 'review_again')
        this.schedule(state);

    });
  }

  private deferCaptionSiblings(state: DelegationConnection, review: VoicePreparedReview): string[] {
    const siblings = siblingHandoffsWithinCaption(review);

    // Keep overlapping handoffs behind the same quiet interval. Otherwise a
    // duplicate can admit the partial caption while the original is waiting.
    if (state.captionRetry?.reviewId === review.record.id)
      state.captionRetry.siblings = siblings;

    return siblings;
  }

  private async interpretWithRetry(
    state: DelegationConnection,
    review: VoicePreparedReview,
    controller: AbortController,
    signal: AbortSignal,
    interpret: () => Promise<VoiceTaskIntent>
  ): Promise<VoiceTaskIntent> {
    try {
      return await interpret();
    } catch (error) {
      if (!(error instanceof VoiceIntentValidationError) || signal.aborted || !retryableInterpretation(review, error.message))
        throw error;

      const current = () => !signal.aborted
        && this.connections.get(review.session.identity.sessionId) === state
        && review.revision === review.liveSession.contextRevision
        && (!review.record.inputSpan || spanIsCurrent(review.record.inputSpan, review.liveSession.entries()));
      const owner = state.reviewLeaseOwner;
      const owned = current() && owner && await this.repository.renewReview(review.session.identity, owner, Date.now()).catch(() => false);

      if (!owned || !current()) {
        controller.abort('review_changed_before_retry');
        throw error;
      }

      this.logger.info('Voice interpretation retry', {
        sessionId: review.session.identity.sessionId, evidenceId: review.record.id,
        contextRevision: review.revision, reason: error.message, attempt: 2
      });
    }

    // Only interpretation is repeated, once, within the original deadline. No decision has been applied.
    return interpret();
  }

  private async releaseReviewHolds(state: DelegationConnection, review: VoiceDelegationRecord): Promise<void> {
    const session = state.session;

    const records = await this.records(session);

    for (const task of this.currentTaskRecords(records)) {
      const taskId = task.taskId ?? task.id;
      const control = await measureLatency(this.logger, 'dependency.repository.taskControl', {}, () => this.repository.taskControl(session.identity.sessionId, session.identity.userId, taskId));
      const holds = control?.holds ?? (control?.hold ? [control.hold] : []);
      const own = holds.find(hold => hold.id === `review:${review.id}`
        && hold.evidenceId === review.id && ['review_failure', 'review_pending'].includes(hold.kind ?? ''));

      if (!own || control?.taskRevision !== (task.taskRevision ?? 1) || control.runId !== task.runId)
        continue;

      await measureLatency(this.logger, 'dependency.repository.setTaskHold', {}, () =>
        this.repository.setTaskHold(session.identity, taskId, control.taskRevision, null, own.id,
          ...(review.changedCaptionMessageId ? [review] as const : [])));
      // The Run authority still checks approval and every independent hold before resuming.
      await this.runs.resumeVoiceTask(task.runId, session.identity.userId);
      await this.present(state, task.id);
    }
  }

  private currentTaskRecords(records: VoiceDelegationRecord[]): VoiceDelegationRecord[] {
    const current = new Map<string, VoiceDelegationRecord>();

    for (const candidate of records) {
      if (candidate.requestContext && candidate.runAdmitted !== true && candidate.status !== 'claimed')
        continue;
      if (candidate.approvalDecision || !candidate.triggerMessageId
        || !['claimed', 'dispatched', 'completed', 'failed'].includes(candidate.status))
        continue;

      const id = candidate.taskId ?? candidate.id;
      const previous = current.get(id);

      if (!previous || (candidate.taskRevision ?? 1) > (previous.taskRevision ?? 1)
        || (candidate.taskRevision ?? 1) === (previous.taskRevision ?? 1)
        && candidate.contextRevision > previous.contextRevision)
        current.set(id, candidate);
    }

    return [...current.values()];
  }

  private async associateResolvedInput(
    state: DelegationConnection,
    session: VoiceDelegationSession,
    record: VoiceDelegationRecord,
    records: VoiceDelegationRecord[],
    messageId: string,
    revision: number
  ): Promise<boolean> {
    const previous = records.find(candidate => candidate.id !== record.id && candidate.status !== 'awaiting_context'
      && !((record.reviewScope === 'delegated_request'
        && ['existing_work', 'delegated_continuation'].includes(candidate.reviewScope ?? '')
        || record.reviewScope === 'delegated_continuation' && candidate.reviewScope === 'existing_work') && !candidate.consumedForIntake)
      && candidate.resolvedInput?.messageId === messageId && candidate.resolvedInput.contextRevision === revision
      && (candidate.inputSpan?.entryId === record.inputSpan?.entryId
        && candidate.inputSpan?.start === record.inputSpan?.start && candidate.inputSpan?.text === record.inputSpan?.text));

    if (!previous)
      return false;

    await this.releaseReviewHolds(state, record);

    record.runId = previous.runId;
    record.taskId = previous.taskId ?? previous.id;
    record.runAdmitted = previous.runAdmitted;
    record.taskRevision = previous.taskRevision;
    record.resolvedInput = previous.resolvedInput;
    record.status = 'completed';
    record.resultDelivered = true;

    await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));

    if (await this.runs.getRun(record.runId, session.identity.userId))
      session.emit('voice.task.associated', { taskId: record.taskId, runId: record.runId, contextRevision: revision });

    return true;
  }

  private async finishTransition(state: DelegationConnection, record: VoiceDelegationRecord): Promise<void> {
    const session = state.session;
    const action = await this.transitions.apply(session.identity, record);

    await this.reviewed(session, record.contextRevision);

    if (action === 'correct')
      await this.dispatch(state, record);
    else
      session.context(
        'commentary',
        'Cancellation was requested. Actions already completed remain in the task.',
        this.providerId(session, record),
        record.id
      );
  }

  private async reviewed(session: VoiceDelegationSession, revision: number): Promise<void> {
    await measureLatency(this.logger, 'dependency.repository.advanceDelegationReview', {}, () => this.repository.advanceDelegationReview(session.identity, revision));
  }

  private async dispatch(state: DelegationConnection, record: VoiceDelegationRecord): Promise<void> {
    return measureLatency(this.logger, 'voice.dispatch', {
      sessionId: state.session.identity.sessionId,
      delegationId: record.id,
      taskId: record.taskId,
      runId: record.runId
    }, async () => {
      const session = state.session;

      if (!record.triggerMessageId)
        return;

      const started = performance.now();
      const dispatched = await this.dispatches.dispatch(session.identity, record.id);
      this.logger.info('Voice task dispatch', {
        sessionId: session.identity.sessionId,
        delegationId: record.id,
        runId: record.runId,
        contextRevision: record.contextRevision,
        outcome: dispatched?.runAdmitted ? 'admitted' : 'deferred',
        elapsedMs: Math.round(performance.now() - started)
      });

      if (!dispatched) {
        this.schedule(state, 2000);

        return;
      }

      if (dispatched.requestContext)
        session.emit('voice.request.updated', { request: publicRequest(dispatched) });

      if (dispatched.changedCaptionMessageId && !dispatched.runAdmitted) {
        // The caller checks this object for remaining speech after dispatch returns.
        record.status = dispatched.status;
        record.admissionEvidence = undefined;
        if (record.status === 'awaiting_context') this.schedule(state);

        return;
      }

      record = dispatched;
      session.emit('voice.task.associated', { taskId: record.taskId ?? record.id, runId: record.runId, contextRevision: record.contextRevision });

      await this.watch(state, record);

    });
  }

  private providerId(session: VoiceDelegationSession, record: VoiceDelegationRecord): string | null {
    const providerId = record.sourceProviderDelegationId ?? record.providerDelegationId;

    return record.epoch === session.identity.epoch && !providerId.startsWith('gaia-') ? providerId : null;
  }

  private async watch(state: DelegationConnection, record: VoiceDelegationRecord): Promise<void> {
    if (!state.unsubscribers.has(record.runId)) {
      const unsubscribe = await this.events.subscribe(record.runId, event => {
        if (this.connections.get(state.session.identity.sessionId) !== state)
          return;

        void this.runs.resolveRunEventForDelivery(event).then(resolved => {
          if (event.type === 'voice.context.input') {
            state.pendingInput = true;
            this.schedule(state);

            return;
          }

          this.delivery.committed(state.session, resolved);
          state.session.emit('voice.task.event', {
            taskId: record.taskId ?? record.id,
            runId: record.runId,
            event: resolved,
            provenance: 'task_result'
          });

          if (event.type === 'run.waiting_for_voice_context')
            return this.runs.resumeVoiceTask(record.runId, state.session.identity.userId);
          // Streaming text still reaches the UI. Only a terminal Run event can
          // produce a spoken outcome; avoid database reads on every token.
          if (['approval.required', 'run.completed', 'run.failed', 'run.cancelled'].includes(event.type))
            return this.present(state, record.id);
        }).catch(() => state.session.emit('voice.error', { code: 'voice_task_delivery_failed', fatal: false }));
      });
      state.unsubscribers.set(record.runId, unsubscribe);
    }

    await this.present(state, record.id);
  }

  private async present(state: DelegationConnection, recordId: string): Promise<void> {
    return measureLatency(this.logger, 'voice.result.delivery', { sessionId: state.session.identity.sessionId, delegationId: recordId }, async () => {
      if (state.presenting.has(recordId)) {
        state.pendingPresentations.add(recordId);

        return;
      }

      state.presenting.add(recordId);

      try {
        await this.delivery.deliver(state.session, recordId, state.recovering === true, {
          captureTerminalReview: record => this.captureTerminalReview(state, record),
          currentTaskRecords: records => this.currentTaskRecords(records)
        });
      } finally {
        state.presenting.delete(recordId);

        // A terminal event may arrive while the initial snapshot still says
        // running. Re-read once afterward so that completion cannot be lost.
        if (state.pendingPresentations.delete(recordId)
          && this.connections.get(state.session.identity.sessionId) === state)
          await this.present(state, recordId);
      }

    });
  }

  private async captureTerminalReview(state: DelegationConnection, task: VoiceDelegationRecord): Promise<void> {
    const session = state.session;

    if (state.recovering
      || task.status !== 'dispatched')
      return;

    const entries = structuredClone(session.entries());
    const span = nextReviewSpan(entries, await this.records(session), 'existing_work');

    if (!span)
      return;

    const review = this.newRecord(session, `gaia-context:terminal:${task.runId}`);
    review.terminalReview = { taskId: task.taskId ?? task.id, runId: task.runId };
    review.admissionEvidence = captureAdmissionEvidence(entries);
    review.inputSpan = span;
    review.requestReviewPending = true;

    // Claim before changing the task's status so a crash cannot lose queued control
    // evidence at completion. The existing unique provider ID makes this idempotent.
    if (await measureLatency(this.logger, 'dependency.repository.claimDelegation', {}, () => this.repository.claimDelegation(session.identity, review))) {
      state.pendingInput = true;
      this.schedule(state);
    }
  }

}
