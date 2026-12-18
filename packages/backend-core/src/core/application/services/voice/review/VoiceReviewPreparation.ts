import { inject, injectable, optional } from 'inversify';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { MessageRepository } from '../../../../domain/ports/repositories/conversations/MessageRepository.js';
import type { VoiceTextPolicy } from '../../../../domain/ports/speech/VoiceTextPolicy.js';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import type { VoiceDelegationRecord, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';
import { settleReviewedFunction, type VoiceDelegationSession } from '../tasks/VoiceDelegationSession.js';
import type { RunAppService } from '../../runs/RunAppService.js';
import { VoiceTaskApprovalService } from '../tasks/VoiceTaskApprovalService.js';
import { VoiceTaskApprovalTargets } from '../tasks/VoiceTaskApprovalTargets.js';
import type { SubagentRepository } from '../../../../domain/ports/repositories/subagents/SubagentRepository.js';
import { VoiceInputService } from '../intake/VoiceInputService.js';
import { continuationEntries, continuationResult, continuationTaskIds, readbackCorrectionSource } from '../intake/VoiceDelegationContinuation.js';
import { admissionEntries, captureAdmissionEvidence, nextReviewSpan, spanIsCurrent } from './VoiceReviewInput.js';
import { measureLatency } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import type { VoiceReviewPreparationActions, VoiceReviewPreparationContext, VoiceReviewPreparationResult, VoiceReviewTask } from './VoiceReviewContract.js';

/** Captures one review's evidence before model interpretation begins. */
@injectable()
export class VoiceReviewPreparation {
  private readonly approvals: VoiceTaskApprovalService;
  private readonly approvalTargets: VoiceTaskApprovalTargets;

  constructor(
    @inject(CoreTypes.VoiceSessionRepository) private readonly repository: VoiceSessionRepository,
    @inject(CoreTypes.RunAppService) private readonly runs: RunAppService,
    @inject(CoreTypes.MessageRepository) private readonly messages: MessageRepository,
    @inject(CoreTypes.VoiceTextPolicy) text: VoiceTextPolicy,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.VoiceInputService) @optional() private readonly inputs?: VoiceInputService,
    @inject(CoreTypes.SubagentRepository) @optional() workers?: SubagentRepository
  ) {
    this.approvalTargets = new VoiceTaskApprovalTargets(repository, runs, workers);
    this.approvals = new VoiceTaskApprovalService(repository, runs, text, logger, this.approvalTargets);
  }

  async prepare(
    context: VoiceReviewPreparationContext,
    record: VoiceDelegationRecord,
    reviewOnly: boolean,
    actions: VoiceReviewPreparationActions
  ): Promise<VoiceReviewPreparationResult> {
    const liveSession = context.session;

    record.reviewScope ??= reviewOnly ? 'existing_work' : record.requestAnswerTarget || record.clarificationTarget ? 'addressed_answer' : 'delegated_request';

    const capturedEntries = structuredClone(liveSession.entries());
    const session: VoiceDelegationSession = {
      identity: { ...liveSession.identity, reviewLeaseOwner: context.reviewLeaseOwner },
      contextRevision: liveSession.contextRevision,
      entries: () => capturedEntries,
      context: liveSession.context.bind(liveSession),
      emit: liveSession.emit.bind(liveSession)
    };
    const revision = session.contextRevision;

    if (await this.prepareTerminalReview(session, record, capturedEntries, actions))
      return { kind: 'handled' };

    if (await this.prepareAddressedAnswer(session, record))
      return { kind: 'handled' };

    if ((record.awaitingInputRevision !== undefined) && record.awaitingInputRevision !== revision) {
      record.inputSpan = undefined;
      record.awaitingInputRevision = undefined;
      record.awaitingUserEvidenceFingerprint = undefined;

      if (record.tentative && record.reviewScope === 'delegated_request')
        record.admissionEvidence = undefined;
    }

    if (await this.prepareContinuation(session, record, capturedEntries, actions))
      return { kind: 'handled' };

    const admission = await this.prepareAdmissionSpan(session, record, capturedEntries, actions);
    if (admission) return { kind: admission };

    const entry = session.entries().filter(item => item.speaker === 'user').at(-1);
    const messageId = record.inputSpan?.messageId ?? record.triggerMessageId
      ?? (context.latestTypedInput?.revision === revision ? context.latestTypedInput.messageId : entry?.messageId);
    const loadedTrigger = messageId ? await measureLatency(this.logger, 'dependency.messages.getMessage', {}, () => this.messages.getMessage(messageId)) : null;
    const trigger = loadedTrigger ? structuredClone(loadedTrigger) : loadedTrigger;

    if (!trigger)
      return { kind: 'not_ready' };

    const records = await this.records(session);

    if (!record.changedCaptionMessageId && await actions.associateResolvedInput(session, record, records, trigger.id!, revision))
      return { kind: 'handled' };

    const taskRecords = actions.currentTaskRecords(records);
    const tasks = await this.prepareTasks(session, record, records, taskRecords, context.recovering);
    const canonicalText = trigger.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('');
    const capturedInput = capturedEntries.find(item => item.speaker === 'user' && item.messageId === trigger.id);
    const requiresCurrentInput = !!record.continuation?.readbackEntryId || !!record.changedCaptionMessageId || record.reviewScope === 'existing_work' || tasks.some(task => task.pendingApproval || task.childPendingApprovals?.length);

    // A live caption can advance before its canonical message has been materialized.
    // Approval and control reviews must not combine those two input snapshots.
    if (requiresCurrentInput && (revision !== liveSession.contextRevision
      || capturedInput && capturedInput.text !== canonicalText)) {
      this.logger.debug('Voice review waiting for consistent input', {
        sessionId: session.identity.sessionId,
        contextRevision: revision,
        messageId: trigger.id
      });

      if (record.inputSpan) {
        record.inputSpan = undefined;

        await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));
      }

      return { kind: 'not_ready' };
    }

    const input = record.inputSpan?.text ?? canonicalText;

    return {
      kind: 'ready',
      review: {
        liveSession,
        session,
        revision,
        capturedEntries,
        trigger,
        records,
        taskRecords,
        tasks,
        input,
        record
      }
    };
  }

  private async prepareTerminalReview(
    session: VoiceDelegationSession,
    record: VoiceDelegationRecord,
    capturedEntries: VoiceTranscriptEntry[],
    actions: VoiceReviewPreparationActions
  ): Promise<boolean> {
    if (record.terminalReview) {
      const bounded = record.admissionEvidence ? admissionEntries(capturedEntries, record.admissionEvidence) : capturedEntries;
      // Another in-flight review may have consumed this same evidence before the
      // Run finished. Recompute the remaining prefix before requesting another decision.
      const remainingEntries = bounded.length ? bounded : capturedEntries;

      if (!bounded.length)
        record.admissionEvidence = captureAdmissionEvidence(capturedEntries);

      record.inputSpan = nextReviewSpan(remainingEntries, await this.records(session), 'existing_work');

      if (!record.inputSpan) {
        await actions.releaseReviewHolds(record);

        record.status = 'completed';
        record.resultDelivered = true;
        record.requestReviewPending = false;

        await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));

        return true;
      }
    }

    return false;
  }

  private async prepareAddressedAnswer(
    session: VoiceDelegationSession,
    record: VoiceDelegationRecord
  ): Promise<boolean> {
    if (record.requestAnswerTarget) {
      const target = (await this.records(session)).find(item => item.id === record.requestAnswerTarget!.requestId);

      if (!target?.requestContext?.question
        || target.requestContext.question.id !== record.requestAnswerTarget.questionId
        || !['collecting', 'awaiting_clarification', 'needs_attention'].includes(target.requestContext.state)) {
        record.status = 'completed';
        record.requestReviewPending = false;
        record.resultDelivered = true;

        await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));

        session.context(
          'thinking',
          'The addressed question changed before this answer was reviewed. No new task or approval was authorized by this answer.',
          null,
          `request-answer-stale:${record.id}`
        );

        return true;
      }

      record.requestAnswerTarget.expectedRevision = target.requestContext.revision;
    }
    if (record.requestAnswerTarget && !record.triggerMessageId && record.requestCommand?.text) {
      if (!this.inputs)
        throw new Error('Voice request input service is unavailable');

      const input = await this.inputs.persist({ ...session.identity, epoch: record.epoch }, record.requestCommand.text, record.requestCommand.commandId);
      record.triggerMessageId = input.id!;

      await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));
    }

    return false;
  }

  private async prepareContinuation(
    session: VoiceDelegationSession,
    record: VoiceDelegationRecord,
    capturedEntries: VoiceTranscriptEntry[],
    actions: VoiceReviewPreparationActions
  ): Promise<boolean> {
    if (record.continuation) {
      const records = await this.records(session);
      const source = record.continuation;
      const current = source.readbackEntryId
        ? readbackCorrectionSource(records.filter(item => item.id !== record.id), capturedEntries, session.identity.epoch)
        : source;
      const bounded = current?.delegationId === source.delegationId && current.readbackEntryId === source.readbackEntryId
        ? continuationEntries(capturedEntries, source, session.identity.epoch) : [];
      record.inputSpan = nextReviewSpan(bounded, records, 'delegated_continuation');
      if (source.readbackEntryId && record.inputSpan?.start) record.inputSpan = undefined;
      record.admissionEvidence = captureAdmissionEvidence(bounded);

      if (!record.inputSpan) {
        await actions.releaseReviewHolds(record);

        record.status = 'completed';
        record.resultDelivered = true;
        record.requestReviewPending = false;

        await this.repository.updateDelegation(session.identity, record);

        return true;
      }
    }

    return false;
  }

  private async prepareAdmissionSpan(
    session: VoiceDelegationSession,
    record: VoiceDelegationRecord,
    capturedEntries: VoiceTranscriptEntry[],
    actions: VoiceReviewPreparationActions
  ): Promise<'handled' | 'not_ready' | undefined> {
    if ((!record.providerDelegationId.startsWith('gaia-text:')) && !record.requestAnswerTarget) {
      if (record.changedCaptionMessageId) {
        const ids = record.changedCaptionGroup ?? [record.changedCaptionMessageId];
        const entries = capturedEntries.filter(entry => ids.includes(entry.messageId) && entry.speaker === 'user');
        if (record.changedCaptionGroup) {
          if (entries.length !== ids.length || entries.some((entry, i) => entry.messageId !== ids[i])) return 'not_ready';

          const messages = await Promise.all(ids.map(id => this.messages.getMessage(id)));
          if (messages.some((message, i) => message?.role !== 'user' || message.conversationId !== session.identity.conversationId
            || message.content.length !== 1 || message.content[0].type !== 'text' || message.content[0].text !== entries[i].text)) return 'not_ready';
          record.inputSpan = nextReviewSpan(entries, [], record.reviewScope);
        }
        capturedEntries = entries;
        if (!capturedEntries.length) {
          record.status = 'completed';
          record.resultDelivered = true;
          await this.repository.updateDelegation(session.identity, record);

          return 'handled';
        }
        record.admissionEvidence = captureAdmissionEvidence(capturedEntries);
      }
      if (record.reviewScope === 'delegated_request' && !record.admissionEvidence
        && capturedEntries.some(entry => entry.speaker === 'user'))
        record.admissionEvidence = captureAdmissionEvidence(capturedEntries);

      record.inputSpan ??= nextReviewSpan(capturedEntries, await this.records(session), record.reviewScope);

      if (record.inputSpan && !spanIsCurrent(record.inputSpan, capturedEntries))
        record.inputSpan = undefined;
      if (record.inputSpan)
        await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));
      else if (capturedEntries.some(entry => entry.speaker === 'user')) {
        // Another review may have consumed a pending fragment after it became a complete decision.
        // Retiring that review must also release its own execution hold.
        await actions.releaseReviewHolds(record);

        record.status = 'completed';
        record.resultDelivered = true;

        await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));

        settleReviewedFunction(session, record);

        return 'handled';
      }
    }

    return undefined;
  }

  private async prepareTasks(
    session: VoiceDelegationSession,
    record: VoiceDelegationRecord,
    records: VoiceDelegationRecord[],
    taskRecords: VoiceDelegationRecord[],
    recovering: boolean
  ): Promise<VoiceReviewTask[]> {
    const seen = new Set<string>();

    return Promise.all(taskRecords.filter(candidate => {
      if (seen.has(candidate.runId))
        return false;

      seen.add(candidate.runId);

      return true;
    }).map(async candidate => {
      const [run, control] = await Promise.all([
        this.runs.getRun(candidate.runId, session.identity.userId),
        measureLatency(this.logger, 'dependency.repository.taskControl', {}, () => this.repository.taskControl(session.identity.sessionId, session.identity.userId, candidate.taskId ?? candidate.id))
      ]);
      const pendingApproval = ['waiting_for_approval', 'waiting_for_voice_context'].includes(run?.statusDetail ?? '')
        ? await this.approvals.pending(session, candidate.runId) : undefined;
      const children = await this.approvalTargets.children(session, candidate);

      if (pendingApproval && !recovering) {
        const owner = records.find(item => item.runId === candidate.runId && item.status === 'dispatched');

        if (owner)
          await this.approvals.offer(session, owner, pendingApproval);
      }

      if (!recovering)
        for (const child of children.approvals)
          await this.approvals.offerChild(session, candidate, child);

      return {
        taskId: candidate.taskId ?? candidate.id,
        taskRevision: candidate.taskRevision ?? 1,
        hold: control?.hold,
        holds: control?.holds,
        ...(record.continuation ? { controlState: control?.state } : {}),
        run,
        result: run?.resultMessageId
          ? await measureLatency(this.logger, 'dependency.messages.getMessage', {}, async () => {
            const message = await this.messages.getMessage(run.resultMessageId!);

            return record.continuation
              && continuationTaskIds(records, record.continuation).includes(candidate.taskId ?? candidate.id)
              ? continuationResult(message) : message?.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('');
          }) : undefined,
        pendingApproval,
        ...(children.approvals.length ? { childPendingApprovals: children.approvals } : {}),
        ...(children.omitted ? { childApprovalsOmitted: true } : {}),
        input: candidate.acceptedInput ?? (candidate.triggerMessageId ? (await measureLatency(this.logger, 'dependency.messages.getMessage', {}, () => this.messages.getMessage(candidate.triggerMessageId!)))?.content
          .flatMap(item => item.type === 'text' ? [item.text] : []).join('') ?? '' : '')
      };
    }));
  }

  private records(session: VoiceDelegationSession) {
    return this.repository.delegations(session.identity.sessionId, session.identity.userId);
  }
}
