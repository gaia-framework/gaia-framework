import { voiceProposalHash } from '../../../../domain/models/voice/VoiceFirstToolProposal.js';
import { inject, injectable, optional } from 'inversify';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { VoiceTextPolicy } from '../../../../domain/ports/speech/VoiceTextPolicy.js';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import type { VoiceDelegationRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { Run } from '../../../../domain/models/runs/Run.js';
import type { Message } from '../../../../domain/models/messages/Message.js';
import { VoiceStateConflictError } from '../../../../domain/errors/VoiceStateConflictError.js';
import { VoiceIntentValidationError } from '../../../../domain/errors/VoiceIntentValidationError.js';
import type { RunAppService } from '../../runs/RunAppService.js';
import { settleReviewedFunction, voiceReplyTarget, voiceReviewHasRemainder, type VoiceDelegationSession } from '../tasks/VoiceDelegationSession.js';
import type { VoiceTaskIntent } from './VoiceTaskIntentResolver.js';
import type { VoicePreparedReview } from './VoiceReviewContract.js';
import { selectVoiceApproval } from './VoiceReviewContract.js';
import type { SubagentRepository } from '../../../../domain/ports/repositories/subagents/SubagentRepository.js';
import { VoiceTaskApprovalTargets } from '../tasks/VoiceTaskApprovalTargets.js';
import { VoiceTaskApprovalService } from '../tasks/VoiceTaskApprovalService.js';
import { VoiceTaskTransitionService } from '../tasks/VoiceTaskTransitionService.js';
import { continuationEntries, continuationTaskIds } from '../intake/VoiceDelegationContinuation.js';
import { finishesUnacceptedIntake, retainsTentativeEvidence } from '../intake/VoiceRequestIntakePolicy.js';
import { consumeReviewSpan, userEvidenceFingerprint } from './VoiceReviewInput.js';
import { applyRequestProposal, captureRequestEvidence, publicRequest, stageRequestSourceResolution } from '../session/VoiceRequestContext.js';
import { measureLatency, observeLatency } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';

export interface VoiceReviewDecisionActions {
  isCurrent?(): boolean;
  releaseReviewHolds(record: VoiceDelegationRecord): Promise<void>;
  present(recordId: string): Promise<void>;
  finishTransition(record: VoiceDelegationRecord): Promise<void>;
  dispatch(record: VoiceDelegationRecord): Promise<void>;
}

export interface VoiceReviewFailureContext {
  review: VoicePreparedReview;
  timing: { started: number; preparationMs: number; modelStarted: number };
  signal: AbortSignal;
}

export interface VoiceReviewDecisionContext extends VoiceReviewFailureContext {
  intent: VoiceTaskIntent;
  audit: NonNullable<VoiceDelegationRecord['intakeReview']>;
  recovering: boolean;
  reviewOnly: boolean;
}

/** Applies reviewed intent through the existing task and approval authorities. */
@injectable()
export class VoiceReviewDecisionService {
  private readonly approvals: VoiceTaskApprovalService;
  private readonly approvalTargets: VoiceTaskApprovalTargets;
  private readonly transitions: VoiceTaskTransitionService;

  constructor(
    @inject(CoreTypes.VoiceSessionRepository) private readonly repository: VoiceSessionRepository,
    @inject(CoreTypes.RunAppService) private readonly runs: RunAppService,
    @inject(CoreTypes.VoiceTextPolicy) private readonly text: VoiceTextPolicy,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.SubagentRepository) @optional() workers?: SubagentRepository
  ) {
    this.approvalTargets = new VoiceTaskApprovalTargets(repository, runs, workers);
    this.approvals = new VoiceTaskApprovalService(repository, runs, text, logger, this.approvalTargets);
    this.transitions = new VoiceTaskTransitionService(repository, runs);
  }

  async apply(context: VoiceReviewDecisionContext, actions: VoiceReviewDecisionActions): Promise<'handled' | 'review_again'> {
    if (context.signal.aborted)
      return 'review_again';

    if (await this.clarificationNeedsRefresh(context, actions)
      || context.intent.firstHandoffDecision && actions.isCurrent?.() === false)
      return 'review_again';

    const { tasks, record } = context.review;
    const { intent } = context;

    if (record.continuation && intent.followUpTaskId)
      record.continuation.taskRevision = tasks.find(task => task.taskId === intent.followUpTaskId)?.taskRevision;

    record.intakeReview = context.audit;
    record.tentative = false;

    if (await this.applyIntake(context, actions) || await this.applyPendingControl(context))
      return 'handled';

    const previous = await this.prepareTaskAction(context, actions);

    if (intent.action === 'approve' || intent.action === 'reject')
      await this.applyApproval(context, previous, intent.action);
    else if (intent.action === 'none' || intent.action === 'clarify')
      await this.finishConversation(context);
    else if (previous && (intent.action === 'cancel' || intent.action === 'correct'))
      await this.applyTransition(context, actions, previous, intent.action);
    else if (previous && intent.action === 'continue')
      await this.applyContinuation(context, actions, previous);
    else
      await this.admit(context, actions);

    return 'handled';
  }

  /** A clarification cannot describe a task snapshot superseded while interpretation ran. */
  private async clarificationNeedsRefresh(
    context: VoiceReviewDecisionContext,
    actions: VoiceReviewDecisionActions
  ): Promise<boolean> {
    const { review, signal } = context;

    if (context.intent.clarificationKind === 'approval_selection') {
      const parent = review.taskRecords.find(record => (record.taskId ?? record.id) === context.intent.taskId);
      const task = review.tasks.find(candidate => candidate.taskId === context.intent.taskId);
      const current = () => !signal.aborted && actions.isCurrent?.() !== false && review.revision === review.liveSession.contextRevision;

      return !current() || !parent || !task || !await this.approvalTargets.selectionCurrent(review.session, parent, task) || !current();
    }

    if (!isUnadmittedClarification(context))
      return false;

    const unsettled = review.tasks.flatMap(task => task.run
      && ['queued', 'running'].includes(task.run.status) ? [task.run] : []);
    const currentReview = () => !signal.aborted && actions.isCurrent?.() !== false
      && review.revision === review.liveSession.contextRevision;

    for (const captured of new Map(unsettled.map(run => [run.id, run])).values()) {
      if (!currentReview())
        return true;

      const current = await this.runs.getRun(captured.id, review.session.identity.userId);

      if (!currentReview() || !ownsCapturedRun(current, captured.id, review.session.identity))
        return true;

      if (hasNewTaskOutcome(captured, current)) {
        this.logger.info('Voice clarification review refreshed', {
          sessionId: review.session.identity.sessionId,
          reviewId: review.record.id,
          runId: captured.id,
          capturedStatus: captured.status,
          currentStatus: current.status,
          resultAvailableChanged: !!current.resultMessageId && current.resultMessageId !== captured.resultMessageId
        });

        return true;
      }
    }

    return !currentReview();
  }

  async failed(
    context: VoiceReviewFailureContext,
    error: unknown
  ): Promise<void> {
    const { session, revision, capturedEntries, trigger, records, tasks, input, record } = context.review;
    const { started, preparationMs, modelStarted } = context.timing;

    const reason = error instanceof VoiceIntentValidationError ? error.message : 'review_failed';
    this.logger.warn('Voice intent review failed', { sessionId: session.identity.sessionId, reviewId: record.id, reason });

    if (record.clarificationTarget) {
      await this.retainFailedTaskClarification(session, record, trigger, { started, preparationMs, modelStarted }, reason);

      return;
    }

    const related = record.continuation ? new Set(continuationTaskIds(records, record.continuation)) : undefined;
    const candidates = tasks.filter(item => item.run
      && ['queued', 'running'].includes(item.run.status)
      && (!related || related.has(item.taskId)));
    const affectedTasks: typeof tasks = [];

    for (const task of candidates) {
      // Interpretation may outlast the Run captured in the review.
      const currentRun = await this.runs.getRun(task.run!.id, session.identity.userId);
      if (context.signal.aborted)
        return;
      if (!currentRun || !['queued', 'running'].includes(currentRun.status))
        continue;

      await measureLatency(this.logger, 'dependency.repository.setTaskHold', {}, () => this.repository.setTaskHold(session.identity, task.taskId, task.taskRevision,
        {
          id: `review:${record.id}`,
          evidenceId: record.id,
          kind: 'review_failure',
          question: 'I could not finish checking the latest instruction. Please clarify whether this task should continue or change.'
        }));
      affectedTasks.push(task);
    }
    if (finishesUnacceptedIntake(record, { action: 'clarify' })) {
      record.intakeReview = {
        at: Date.now(),
        messageId: trigger.id!,
        contextRevision: revision,
        action: 'needs_attention',
        classifiedAction: 'unresolved',
        reason,
        preparationMs,
        modelMs: Math.round(performance.now() - modelStarted),
        elapsedMs: Math.round(performance.now() - started)
      };

      await this.finishUnacceptedIntake(session, record, trigger, input, {
        action: 'clarify',
        clarification: affectedTasks.length > 0
          ? 'The voice request remains paused. I could not confirm a change to the underlying work. Please tell me what to do next.'
          : 'I could not reliably identify the requested work. Please repeat what you want me to do.'
      });

      return;
    }
    if (!record.requestAnswerTarget) {
      record.status = 'awaiting_context';
      record.awaitingInputRevision = revision;
      record.tentative = true;
      record.requestReviewPending = false;
      record.awaitingUserEvidenceFingerprint = userEvidenceFingerprint(record.continuation
        ? continuationEntries(capturedEntries, record.continuation, session.identity.epoch) : capturedEntries);
      record.intakeReview = {
        at: Date.now(),
        messageId: trigger.id!,
        contextRevision: revision,
        action: 'needs_attention',
        classifiedAction: 'unresolved',
        reason,
        preparationMs,
        modelMs: Math.round(performance.now() - modelStarted),
        elapsedMs: Math.round(performance.now() - started)
      };

      await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));

      session.context(
        'commentary',
        affectedTasks.length > 0
          ? 'The voice request remains paused. I could not confirm a change to the underlying work. Please tell me what to do next.'
          : 'I could not match that instruction to a task. Please repeat what you want me to do.',
        this.providerId(session, record),
        record.continuation && !affectedTasks.length
          ? `intake-failed:continuation:${record.id}`
          : `intake-failed:${record.id}`
      );

      return;
    }
    await this.retainFailedRequestReview(session, record, records, trigger, input, { started, preparationMs, modelStarted }, reason);

    return;
  }

  private async applyIntake(context: VoiceReviewDecisionContext, actions: VoiceReviewDecisionActions): Promise<boolean> {
    const { session, revision, capturedEntries, trigger, records, input, record } = context.review;
    const { intent } = context;

    if (finishesUnacceptedIntake(record, intent)) {
      await this.finishUnacceptedIntake(session, record, trigger, input, intent);

      return true;
    }
    record.consumedForIntake = !['existing_work', 'delegated_continuation'].includes(record.reviewScope ?? '')
      || !!intent.requestTarget || !!intent.taskId || !!intent.sourceRequestTarget || !!intent.followUpTaskId;

    if (retainsTentativeEvidence(intent) || record.continuation?.readbackEntryId && intent.action === 'none') {
      // A control fragment may contain the beginning of negation or a correction.
      // Preserve its exact span until fresh input arrives, without spinning or creating a request.
      record.status = 'awaiting_context';
      record.awaitingInputRevision = revision;
      record.resultDelivered = true;
      record.tentative = true;
      record.awaitingUserEvidenceFingerprint = userEvidenceFingerprint(record.continuation
        ? continuationEntries(capturedEntries, record.continuation, session.identity.epoch) : capturedEntries);
      record.requestReviewPending = false;

      await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));

      return true;
    }

    if (intent.sourceRequestTarget)
      stageRequestSourceResolution(
        record,
        records,
        intent,
        captureRequestEvidence(record, trigger, input, intent.consumedCharacters ?? input.length, revision)
      );
    if ((!record.clarificationTarget)
      && await this.resolveRequestContext(actions, session, record, records, intent, trigger, input, revision))
      return true;

    return false;
  }

  private async applyPendingControl(context: VoiceReviewDecisionContext): Promise<boolean> {
    const { session, revision, tasks, record } = context.review;
    const { intent } = context;

    if (record.clarificationTarget) {
      const target = record.clarificationTarget;

      if (intent.taskId && intent.taskId !== target.taskId
        || intent.candidateTaskIds?.some(id => id !== target.taskId)
        || intent.resolvesHoldId && intent.resolvesHoldId !== target.holdId
        || ['new', 'approve', 'reject'].includes(intent.action))
        throw new Error('Clarification cannot authorize another action');
    }
    if (intent.action === 'pending') {
      record.awaitingInputRevision = revision;

      for (const taskId of intent.candidateTaskIds ?? []) {
        const target = tasks.find(task => task.taskId === taskId);

        if (target)
          await measureLatency(this.logger, 'dependency.repository.setTaskHold', {}, () => this.repository.setTaskHold(session.identity, taskId, target.taskRevision,
            {
              id: `review:${record.id}`,
              evidenceId: record.id,
              kind: 'review_pending',
              question: 'Please finish the change to this task.'
            }));
      }

      await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));

      return true;
    }

    return false;
  }

  private async prepareTaskAction(context: VoiceReviewDecisionContext, actions: VoiceReviewDecisionActions): Promise<VoiceDelegationRecord | undefined> {
    const { session, revision, capturedEntries, trigger, taskRecords, input, record } = context.review;
    const { intent } = context;

    record.resolvedInput = { messageId: trigger.id!, contextRevision: revision };

    record.requestReviewPending = false;

    const previous = taskRecords.find(candidate => (candidate.taskId ?? candidate.id) === intent.taskId);

    if (intent.taskId && previous && intent.baseTaskRevision !== undefined
      && intent.baseTaskRevision !== (previous.taskRevision ?? 1))
      throw new VoiceStateConflictError('task_revision');

    if (record.inputSpan)
      consumeReviewSpan(record, capturedEntries, intent.consumedCharacters ?? input.length);

    if (['new', 'correct'].includes(intent.action))
      record.acceptedInput = intent.resolvedInstruction;

    if ((intent.action === 'clarify')
      && intent.clarificationKind !== 'approval_readback' && intent.clarificationKind !== 'approval_selection') {
      const targets = intent.candidateTaskIds ?? (intent.taskId ? [intent.taskId] : []);

      for (const taskId of targets) {
        const target = taskRecords.find(candidate => (candidate.taskId ?? candidate.id) === taskId);

        if (!target)
          throw new Error('Unknown clarification target');

        await measureLatency(this.logger, 'dependency.repository.setTaskHold', {}, () => this.repository.setTaskHold(session.identity, taskId, target.taskRevision ?? 1,
          {
            id: record.id,
            evidenceId: record.id,
            question: intent.clarification ?? 'Please clarify the change to this task.'
          }));
      }
    }

    // A correction/cancellation clears holds in its authority transaction, never beforehand.
    // A clarification installs its replacement hold before releasing a review failure.
    if (!['correct', 'cancel'].includes(intent.action) && intent.clarificationKind !== 'approval_selection')
      await actions.releaseReviewHolds(record);

    if (previous && intent.action === 'continue' && intent.resolvesHoldId) {
      await measureLatency(this.logger, 'dependency.repository.setTaskHold', {}, () => this.repository.setTaskHold(session.identity, previous.taskId ?? previous.id, previous.taskRevision ?? 1, null, intent.resolvesHoldId));
      await this.runs.resumeVoiceTask(previous.runId, session.identity.userId);
      await actions.present(previous.id);
    }

    return previous;
  }

  private async applyApproval(context: VoiceReviewDecisionContext, previous: VoiceDelegationRecord | undefined, action: 'approve' | 'reject'): Promise<void> {
    const { session, revision, trigger, tasks, record } = context.review;
    const { intent } = context;
    const { started } = context.timing;

    const selection = selectVoiceApproval(tasks.find(task => task.taskId === intent.taskId), intent.approvalRequestId);
    const approval = selection?.approval;

    await this.reviewed(session, revision);

    const guard = context.recovering ? 'background_recovery' : !previous ? 'unknown_task'
      : !approval ? 'no_pending_request' : approval.approvalRequestId !== intent.approvalRequestId ? 'request_mismatch'
        : intent.confirmation !== trigger.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('').trim() ? 'confirmation_mismatch' : undefined;

    if (guard) {
      context.audit.reason = guard;
      this.logger.info('Voice approval intake declined', {
        sessionId: session.identity.sessionId,
        delegationId: record.id,
        requestId: approval?.approvalRequestId,
        messageId: trigger.id,
        contextRevision: revision,
        action: intent.action,
        reason: guard,
        elapsedMs: Math.round(performance.now() - started)
      });
    }

    const reply = !guard && previous && approval
      ? selection?.child
        ? await this.approvals.decideChild(session, record, previous, selection.child, action)
        : await this.approvals.decide(session, record, previous, approval, action)
      : { presentation: 'commentary' as const, text: 'No decision was submitted. Please identify the current request you want to approve or reject.' };

    record.status = 'completed';
    record.resultDelivered = true;

    await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));

    // A spoken confirmation already has a conversational turn. Let the saved result supply
    // the next announcement. Typed decisions and actionable approval feedback still speak.
    const presentation = trigger.voice?.kind === 'spoken' ? reply.presentation : 'commentary';
    if (presentation === 'commentary') {
      const rejection = record.approvalDecision?.state === 'confirmed' && record.approvalDecision.action === 'reject';
      if (rejection && previous) {
        session.context('commentary', reply.text, this.providerId(session, record), `decision:${record.id}`, undefined,
          { task: previous.id, speech: reply.text, rejected: true });
      } else {
        session.context('commentary', reply.text, this.providerId(session, record), `decision:${record.id}`);
      }
    }

    return;

  }

  private async finishConversation(context: VoiceReviewDecisionContext): Promise<void> {
    const { session, revision, record } = context.review;
    const { intent, reviewOnly } = context;

    record.status = 'completed';
    record.resultDelivered = true;
    const replied = intent.action === 'none' && !reviewOnly
      && await this.replyToTypedConversation(session, record, intent.spokenReply, intent.preparedMemoryReply);

    if (!replied)
      await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));
    if (intent.action === 'clarify')
      session.context(
        'commentary',
        intent.clarification ?? 'What would you like me to do?',
        this.providerId(session, record),
        record.id
      );
    else {
      await this.reviewed(session, revision);
      settleReviewedFunction(session, record);
    }
  }

  private async applyTransition(context: VoiceReviewDecisionContext, actions: VoiceReviewDecisionActions, previous: VoiceDelegationRecord, action: 'cancel' | 'correct'): Promise<void> {
    const { session, revision, trigger, record } = context.review;

    record.requestId = previous.requestId ?? previous.requestContext?.id;
    record.triggerMessageId = trigger.id;
    record.contextRevision = revision;

    if (action === 'correct') {
      const answer = this.correctedAnswer(context, previous);
      record.correctedToolAnswer = typeof answer === 'string' ? undefined : answer;
      observeLatency(this.logger, 'voice.corrected_result.review', {
        runId: record.runId, reason: typeof answer === 'string' ? answer : 'eligible'
      });
    }

    await this.transitions.stage(session.identity, record, previous, action);
    await actions.finishTransition(record);

    return;

  }

  private correctedAnswer({ intent, review }: VoiceReviewDecisionContext, previous: VoiceDelegationRecord) {
    const task = review.tasks.find(item => item.taskId === intent.taskId);
    const approval = task?.pendingApproval;
    const instruction = review.record.acceptedInput;

    // The reviewer sees at most 500 characters of the prior task. A partial view cannot
    // establish that the receipt answers every part of the revised request.
    if (!task || task.input.length > 500 || !instruction) return 'incomplete_task_context';
    if (approval?.status !== 'pending') return 'no_pending_approval';
    if (approval.gatedToolCalls.length !== 1 || approval.completedToolCalls?.length) return 'not_one_unexecuted_call';
    if (!intent.correctedReceiptArguments) return 'revised_arguments_absent';

    // Preserve obligations from the original task and application instructions. A correction
    // can narrow receipt eligibility but cannot introduce it for an ordinary multi-step Run.
    const call = approval.gatedToolCalls[0];
    const prior = previous.firstToolProposal?.receiptAnswersRequest ? previous.firstToolProposal : previous.correctedToolAnswer;
    if (!prior) return 'prior_receipt_ineligible';
    if (prior.runId !== previous.runId || prior.name !== call.toolName) return 'prior_call_mismatch';
    if ('argumentsHash' in prior ? prior.argumentsHash !== call.toolArgumentsHash : call.providerCallId !== 'call_' + prior.runId)
      return 'prior_call_mismatch';

    try {
      const args: unknown = JSON.parse(intent.correctedReceiptArguments);
      if (!args || typeof args !== 'object' || Array.isArray(args)) return 'invalid_revised_arguments';

      return { runId: review.record.runId, name: prior.name, schemaHash: prior.schemaHash,
        sourceHash: voiceProposalHash(instruction.trim()), argumentsHash: voiceProposalHash(args) };
    } catch {
      return 'invalid_revised_arguments';
    }
  }

  private async applyContinuation(context: VoiceReviewDecisionContext, actions: VoiceReviewDecisionActions, previous: VoiceDelegationRecord): Promise<void> {
    const { session, revision, tasks, record } = context.review;
    const { intent } = context;

    const task = tasks.find(item => item.taskId === intent.taskId);
    const control = await measureLatency(this.logger, 'dependency.repository.taskControl', {}, () => this.repository.taskControl(session.identity.sessionId, session.identity.userId, intent.taskId!));
    const holds = control?.holds ?? (control?.hold ? [control.hold] : []);
    // One provider handoff can contain a status follow-up and a fresh
    // request. Only the consumed prefix is settled at this point.
    const remaining = !holds.length && voiceReviewHasRemainder(record);
    session.context(
      record.reviewScope === 'delegated_request' && holds.length > 0 ? 'commentary' : 'thinking',
      this.text.truncate(
        JSON.stringify({
          taskId: intent.taskId,
          actualStatus: task?.run?.status,
          statusDetail: task?.run?.statusDetail,
          pendingApproval: task?.pendingApproval?.status,
          holds,
          result: task?.result,
          instruction: 'Report this actual status. Explain any outstanding hold and its question. Approved does not mean executed. A terminal task is no longer working; never promise an unstarted follow-up.'
        }),
        480
      ),
      this.providerId(session, record),
      remaining ? `task-status:partial:${record.id}` : `task-status:${record.id}`
    );

    if (task?.run && !['queued', 'running'].includes(task.run.status)) {
      record.status = 'completed';
      record.resultDelivered = true;

      await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));
      await this.reviewed(session, revision);

      return;
    }

    // Associate additional delegations with the same GAIA task; keep one announcement path.
    record.runId = previous.runId;
    record.taskId = previous.taskId ?? previous.id;
    record.runAdmitted = previous.runAdmitted;
    record.status = 'completed';
    record.resultDelivered = true;

    await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));
    await this.reviewed(session, revision);

    session.emit('voice.task.associated', { taskId: record.taskId, runId: record.runId, contextRevision: revision });

    return;

  }

  private async admit(context: VoiceReviewDecisionContext, actions: VoiceReviewDecisionActions): Promise<void> {
    const { session, revision, trigger, record } = context.review;

    record.triggerMessageId = trigger.id;
    record.contextRevision = revision;
    record.reviewedContextRevision = revision;
    record.status = 'claimed';

    await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));
    await this.reviewed(session, revision);
    await actions.dispatch(record);
  }

  private async finishUnacceptedIntake(
    session: VoiceDelegationSession,
    record: VoiceDelegationRecord,
    trigger: Message,
    input: string,
    intent: VoiceTaskIntent
  ): Promise<void> {
    if (record.inputSpan && input.length)
      consumeReviewSpan(record, session.entries(), intent.consumedCharacters || input.length);

    record.status = 'completed';
    record.tentative = false;
    record.requestReviewPending = false;
    record.consumedForIntake = true;
    record.resultDelivered = true;
    record.resolvedInput = { messageId: trigger.id!, contextRevision: session.contextRevision };
    const question = intakeQuestion(session, record, intent);

    if (question) {
      record.intakeClarification = { text: question, messageId: intent.questionMessageId };

      if (!intent.questionMessageId) {
        // Claim delivery before sending. Reconnect must not repeat an uncertain spoken question.
        record.delivery = { state: 'sent', epoch: session.identity.epoch, commandId: `intake-clarification:${record.id}` };
        record.resultDelivered = false;
      }
    }

    await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));
    await this.reviewed(session, session.contextRevision);

    if (question && !intent.questionMessageId && record.delivery) {
      session.context('commentary', question, this.providerId(session, record), record.delivery.commandId);
      return;
    }

    if (!question)
      await this.replyToTypedConversation(session, record, intent.spokenReply, intent.preparedMemoryReply);

    settleReviewedFunction(session, record);
  }

  private async retainFailedTaskClarification(
    session: VoiceDelegationSession,
    record: VoiceDelegationRecord,
    trigger: Message,
    timing: { started: number; preparationMs: number; modelStarted: number },
    reason: string
  ): Promise<void> {
    // The answer already belongs to a real task checkpoint. Keep that task's existing holds,
    // question and provider calls intact; a failed interpretation cannot create another request.
    record.status = 'superseded';
    record.requestReviewPending = false;
    record.intakeReview = {
      at: Date.now(),
      messageId: trigger.id!,
      contextRevision: session.contextRevision,
      action: 'needs_attention',
      classifiedAction: 'unresolved',
      reason,
      preparationMs: timing.preparationMs,
      modelMs: Math.round(performance.now() - timing.modelStarted),
      elapsedMs: Math.round(performance.now() - timing.started)
    };

    await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));

    session.context(
      'commentary',
      'I could not reliably interpret that answer. The task is still paused at its existing question. Please clarify whether it should continue or change.',
      this.providerId(session, record),
      `task-answer-failed:${record.id}`
    );
  }

  private async retainFailedRequestReview(
    session: VoiceDelegationSession,
    record: VoiceDelegationRecord,
    records: VoiceDelegationRecord[],
    trigger: Message,
    input: string,
    timing: { started: number; preparationMs: number; modelStarted: number },
    reason: string
  ): Promise<void> {
    const question = 'I could not reliably resolve this request. Please restate what you want me to do.';

    if (record.inputSpan && input.length)
      consumeReviewSpan(record, session.entries(), input.length);

    const request = applyRequestProposal(record, records, {
      action: 'clarify',
      clarification: question,
      requestTarget: record.requestAnswerTarget
    }, captureRequestEvidence(record, trigger, input, input.length, session.contextRevision))!;
    request.requestContext!.state = 'needs_attention';
    request.requestContext!.questionAnnouncement = { questionId: request.requestContext!.question!.id, attemptedAt: Date.now() };
    record.intakeReview = {
      at: Date.now(),
      messageId: trigger.id!,
      contextRevision: session.contextRevision,
      action: 'needs_attention',
      classifiedAction: 'unresolved',
      reason,
      preparationMs: timing.preparationMs,
      modelMs: Math.round(performance.now() - timing.modelStarted),
      elapsedMs: Math.round(performance.now() - timing.started)
    };

    await measureLatency(this.logger, 'dependency.repository.applyRequestReview', {}, () => this.repository.applyRequestReview(session.identity, record, request));

    this.logger.warn('Voice request review needs attention', {
      sessionId: session.identity.sessionId,
      requestId: request.id,
      reviewId: record.id,
      reason
    });
    session.emit('voice.request.updated', { request: publicRequest(request) });
    session.context('commentary', question, this.providerId(session, record), `request-failed:${record.id}`);
  }

  private async resolveRequestContext(
    actions: VoiceReviewDecisionActions,
    session: VoiceDelegationSession,
    review: VoiceDelegationRecord,
    records: VoiceDelegationRecord[],
    intent: VoiceTaskIntent,
    trigger: Message,
    input: string,
    revision: number
  ): Promise<boolean> {
    // Task corrections/approvals continue through the existing task authority path.
    if (!intent.requestTarget && (intent.taskId || intent.candidateTaskIds?.length || review.clarificationTarget
      || !['new', 'pending', 'clarify'].includes(intent.action)))
      return false;

    const count = intent.consumedCharacters || input.length;

    if (review.inputSpan)
      consumeReviewSpan(review, session.entries(), count);

    review.resolvedInput = { messageId: trigger.id!, contextRevision: revision };
    const evidence = captureRequestEvidence(review, trigger, input, count, revision);
    const request = applyRequestProposal(review, records, intent, evidence);

    if (!request)
      return false;

    const question = request.requestContext!.question;
    const announceQuestion = intent.action === 'clarify' && question && question.source !== 'live'
      && request.requestContext!.questionAnnouncement?.questionId !== question.id;

    if (announceQuestion)
      request.requestContext!.questionAnnouncement = { questionId: question.id, attemptedAt: Date.now() };

    const committing = performance.now();

    await measureLatency(this.logger, 'dependency.repository.applyRequestReview', {}, async () => {
      if (this.repository.applyRequestReviewAndAdvance)
        return this.repository.applyRequestReviewAndAdvance(session.identity, review, request, revision);

      await this.repository.applyRequestReview(session.identity, review, request);
      await this.reviewed(session, revision);
    });

    this.logger.info('Voice request state committed', {
      sessionId: session.identity.sessionId,
      requestId: request.id,
      reviewId: review.id,
      requestRevision: request.requestContext!.revision,
      state: request.requestContext!.state,
      inputRevision: revision,
      elapsedMs: Math.round(performance.now() - committing)
    });
    session.emit('voice.request.updated', { request: publicRequest(request) });
    const context = request.requestContext!;
    // The Activity event already exposes admission. Sending it back to Live can
    // prompt another spoken acknowledgment before the tool has anything to report.
    if (context.state !== 'accepted_for_dispatch') {
      session.context(
        'thinking',
        this.text.truncate(
          JSON.stringify({
            request: publicRequest(request),
            instruction: 'This is actual backend state. Collecting or awaiting clarification is not a running task. Accepted work is queued; do not claim a tool has executed until its result arrives.'
          }),
          480
        ),
        this.providerId(session, review),
        `request-state:${request.id}:${context.revision}`
      );
    }

    if (context.question && announceQuestion)
      session.context(
        'commentary',
        context.question.text,
        this.providerId(session, review),
        `request-question:${context.question.id}`
      );
    if (context.state === 'cancelled')
      session.context(
        'commentary',
        'This unresolved request was cancelled. No task was dispatched.',
        this.providerId(session, review),
        `request-cancel:${request.id}:${context.revision}`
      );
    if (context.state === 'resolved')
      await this.replyToTypedConversation(session, review, intent.spokenReply, intent.preparedMemoryReply);

    if (request.status === 'claimed')
      await actions.dispatch(request);

    return true;
  }

  private async replyToTypedConversation(
    session: VoiceDelegationSession,
    record: VoiceDelegationRecord,
    reply?: string,
    preparedMemoryReply = false
  ): Promise<boolean> {
    if (!record.providerDelegationId.startsWith('gaia-text:') || record.delivery || !reply)
      return false;

    const saved = await measureLatency(this.logger, 'dependency.repository.find', {}, () => this.repository.find(session.identity.sessionId, session.identity.userId));

    if (saved?.status !== 'active' || saved.generation !== session.identity.generation || saved.epoch !== record.epoch)
      return false;

    // Deliver the prepared reply once. Claim before sending so an
    // uncertain provider write cannot cause another spoken announcement during reconciliation.
    record.resultDelivered = false;
    record.delivery = { state: 'sent', epoch: session.identity.epoch, commandId: `reply:${record.id}:${session.identity.epoch}` };

    await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));

    // WebRTC and GPT Live 1.2 over WebSocket can accept commentary
    // without speaking it. Use the verified readback for the reviewed
    // answer only. The caller's original text stays in context.
    const readBack = preparedMemoryReply
      || session.identity.clientTransport === 'webrtc'
      || saved.modelId === 'openai:gpt-live-1.2';

    session.context(readBack ? 'reply' : 'commentary', reply, null, record.delivery.commandId);

    return true;
  }

  private async reviewed(session: VoiceDelegationSession, revision: number): Promise<void> {
    await measureLatency(this.logger, 'dependency.repository.advanceDelegationReview', {}, () => this.repository.advanceDelegationReview(session.identity, revision));
  }

  private providerId(session: VoiceDelegationSession, record: VoiceDelegationRecord): string | null {
    return voiceReplyTarget(session, record, 'task');
  }

}

/** A new spoken handoff needs an answer even when there is too little evidence to start work. */
function intakeQuestion(session: VoiceDelegationSession, record: VoiceDelegationRecord, intent: VoiceTaskIntent): string | undefined {
  if (intent.action === 'clarify')
    return intent.clarification?.trim() || 'Please repeat the request with the missing details.';

  if (intent.action !== 'pending' || !isFreshSpokenHandoff(session, record) || voiceReviewHasRemainder(record))
    return;

  return 'I need the full request before I can start that task. Could you repeat it?';
}

function isFreshSpokenHandoff(session: VoiceDelegationSession, record: VoiceDelegationRecord): boolean {
  return record.reviewedContextRevision == null && !record.runAdmitted && !!voiceReplyTarget(session, record, 'task');
}

function isUnadmittedClarification({ review, intent }: VoiceReviewDecisionContext): boolean {
  const repeat = intent.action === 'pending' && isFreshSpokenHandoff(review.session, review.record);

  return (intent.action === 'clarify' || repeat) && review.record.runAdmitted !== true
    && intent.clarificationKind !== 'approval_readback' && intent.clarificationKind !== 'approval_selection'
    && finishesUnacceptedIntake(review.record, intent);
}

function ownsCapturedRun(
  run: Run | null,
  runId: string,
  identity: VoiceDelegationSession['identity']
): run is Run {
  return !!run && run.id === runId && run.userId === identity.userId
    && run.conversationId === identity.conversationId;
}

function hasNewTaskOutcome(captured: Run, current: Run): boolean {
  return ['completed', 'failed', 'cancelled'].includes(current.status)
    || !!current.resultMessageId && current.resultMessageId !== captured.resultMessageId;
}
