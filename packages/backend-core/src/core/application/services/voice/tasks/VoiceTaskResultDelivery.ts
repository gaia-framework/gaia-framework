import type { VoiceDeliveryObserver } from '../session/VoiceTurnTelemetry.js';
import type { RunDiagnosticSink } from '../../../../domain/ports/services/runs/RunDiagnosticSink.js';
import type { ToolInvocationContentItem } from '../../../../domain/models/messages/Message.js';
import type { RunEvent } from '../../../../domain/models/runs/RunEvent.js';
import type { VoiceToolReceipt } from '../../../../domain/models/voice/VoiceToolReceipt.js';
import type { ToolInvocationService } from '../../../../domain/services/tools/ToolInvocationService.js';
import type { Run } from '../../../../domain/models/runs/Run.js';
import { inject, injectable, optional } from 'inversify';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { VoiceDelegationRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { MessageRepository } from '../../../../domain/ports/repositories/conversations/MessageRepository.js';
import type { VoiceTextPolicy } from '../../../../domain/ports/speech/VoiceTextPolicy.js';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { VoiceStateConflictError } from '../../../../domain/errors/VoiceStateConflictError.js';
import type { RunAppService } from '../../runs/RunAppService.js';
import { voiceReplyTarget, type VoiceDelegationSession } from './VoiceDelegationSession.js';
import { captureAdmissionEvidence } from '../review/VoiceReviewInput.js';
import { VoiceTaskApprovalService } from './VoiceTaskApprovalService.js';
import { VoiceTaskApprovalTargets } from './VoiceTaskApprovalTargets.js';
import type { SubagentRepository } from '../../../../domain/ports/repositories/subagents/SubagentRepository.js';
import { VoiceTaskStatusContext } from './VoiceTaskStatusContext.js';
import { measureLatency } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';

export interface VoiceTaskResultDeliveryActions {
  captureTerminalReview(record: VoiceDelegationRecord): Promise<void>;
  currentTaskRecords(records: VoiceDelegationRecord[]): VoiceDelegationRecord[];
}

/** Persists delivery intent before submitting an authoritative task outcome. */
@injectable()
export class VoiceTaskResultDelivery {
  private readonly latestReceipts = new WeakMap<VoiceDelegationSession, Map<string, number>>();
  private readonly approvals: VoiceTaskApprovalService;
  private readonly taskStatusContext: VoiceTaskStatusContext;
  private readonly approvalTargets: VoiceTaskApprovalTargets;

  constructor(
    @inject(CoreTypes.VoiceSessionRepository) private readonly repository: VoiceSessionRepository,
    @inject(CoreTypes.RunAppService) private readonly runs: RunAppService,
    @inject(CoreTypes.MessageRepository) private readonly messages: MessageRepository,
    @inject(CoreTypes.VoiceTextPolicy) private readonly text: VoiceTextPolicy,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.SubagentRepository) @optional() workers?: SubagentRepository,
    @inject(CoreTypes.ToolInvocationService) @optional() private readonly invocations?: ToolInvocationService,
    @inject(CoreTypes.RunDiagnosticSink) @optional() private readonly diagnostics?: RunDiagnosticSink,
  ) {
    this.approvalTargets = new VoiceTaskApprovalTargets(repository, runs, workers);
    this.approvals = new VoiceTaskApprovalService(repository, runs, text, logger, this.approvalTargets);
    this.taskStatusContext = new VoiceTaskStatusContext(repository, runs, text);
  }

  committed(session: VoiceDelegationSession, event: RunEvent): void {
    if (event.type !== 'message.tool_invocation.updated') return;

    const invocation = (event.payload as { toolInvocation?: ToolInvocationContentItem } | null)?.toolInvocation;
    const receipt = invocation && this.invocations?.readVoiceReceipt?.(invocation);
    if (receipt) this.publishReceipt(session, event.runId, receipt);
  }

  private publishReceipt(session: VoiceDelegationSession, runId: string, receipt: VoiceToolReceipt): void {
    const revisions = this.latestReceipts.get(session) ?? new Map<string, number>();
    if ((revisions.get(receipt.resourceId) ?? 0) >= receipt.revision) return;

    revisions.set(receipt.resourceId, receipt.revision);
    this.latestReceipts.set(session, revisions);
    session.emit('voice.tool.committed', { runId, ...receipt });
  }

  async deliver(
    session: VoiceDelegationSession,
    recordId: string,
    recovering: boolean,
    actions: VoiceTaskResultDeliveryActions
  ): Promise<void> {
    const records = await this.records(session);
    const record = records.find(item => item.id === recordId);

    if (!record || record.resultDelivered || record.status === 'superseded')
      return;

    const run = await this.runs.getRun(record.runId, session.identity.userId);

    if (!recovering && run?.statusDetail === 'waiting_for_approval')
      await this.approvals.offer(session, record);

    if (!recovering && run && ['queued', 'running'].includes(run.status)) {
      const children = await this.approvalTargets.children(session, record);

      for (const child of children.approvals)
        await this.approvals.offerChild(session, record, child);
    }

    if (!run || !['completed', 'failed', 'cancelled'].includes(run.status))
      return;

    const [result, saved] = await Promise.all([
      run.resultMessageId
        ? measureLatency(this.logger, 'dependency.messages.getMessage', {}, () => this.messages.getMessage(run.resultMessageId!))
        : null,
      record.delivery ? undefined : measureLatency(this.logger, 'dependency.repository.find', {},
        () => this.repository.find(session.identity.sessionId, session.identity.userId))
    ]);
    const content = result?.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('')
      || (run.status === 'completed' ? 'The task is complete. Its result is available in the task card.' : `The task ${run.status}. Check its recorded status before retrying.`);

    session.emit('voice.task.result', {
      taskId: record.taskId ?? record.id,
      runId: run.id,
      resultMessageId: run.resultMessageId,
      status: run.status
    });

    if (record.delivery) {
      await this.restoreUncertainDelivery(session, record, content);

      return; // Never repeat an uncertain spoken announcement after a crash.
    }

    const status = run.status === 'completed' ? 'completed' : 'failed';
    const canDeliver = saved?.status === 'active' && saved.generation === session.identity.generation;

    if (record.status !== status) {
      if (saved?.status === 'active')
        await actions.captureTerminalReview(record);

      record.status = status;

      // Active delivery commits the terminal state together with its durable claim.
      if (!canDeliver) {
        await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record));
        this.diagnostics?.voice(record.runId, 'session_inactive');
      }
    }

    if (!canDeliver)
      return;

    const receipts = result?.content.flatMap(item => {
      const receipt = item.type === 'tool_invocation' && this.invocations?.readVoiceReceipt?.(item);
      return receipt ? [receipt] : [];
    });
    const receipt = run.status === 'completed' && receipts?.length === 1 ? receipts[0] : undefined;

    if (receipt) this.publishReceipt(session, run.id, receipt);
    const calls = result?.content.filter(item => item.type === 'tool_invocation');
    const answer = run.status === 'completed' && calls?.length === 1
      ? this.invocations?.readVoiceAnswer?.(calls[0]) : undefined;
    const direct = (receipt?.confirmation ?? answer) === content;
    const spokenReceipt = direct || calls?.length === 1 ? receipt : undefined;
    const providerId = this.resultProviderId(session, record, records);
    const evidence = run.status === 'completed' && calls?.length === 1 && !direct && !spokenReceipt
      ? this.invocations?.readVoiceEvidence?.(calls[0]) : undefined;
    const rejected = calls?.some(call => call.status === 'rejected') ?? false;
    await this.submitResult(session, record, run, content, actions, providerId, direct, rejected, spokenReceipt, evidence);
  }

  private directReadback(content: string): string {
    const direction = `Read the saved answer aloud as one complete sentence. Keep the words, quantities and units exactly as given. Answer text: ${JSON.stringify(content)}`;
    // Preserve the answer if adding the direction would cut off the end of a long receipt.
    return this.text.count(direction) <= 480 ? direction : content;
  }

  private async restoreUncertainDelivery(
    session: VoiceDelegationSession,
    record: VoiceDelegationRecord,
    content: string
  ): Promise<void> {
    if (record.delivery!.state === 'sent' && record.delivery!.epoch !== session.identity.epoch) {
      record.delivery!.state = 'uncertain';

      if (!await this.claimCurrentDelivery(session, record))
        return;

      this.diagnostics?.voice(record.runId, 'uncertain');
      session.context(
        'thinking',
        this.text.truncate(
          JSON.stringify({
            taskId: record.taskId,
            result: content,
            priorSpokenDelivery: 'unknown'
          }),
          480
        ),
        null,
        `restore:${record.id}:${session.identity.epoch}`
      );
    }
  }

  private async submitResult(
    session: VoiceDelegationSession,
    record: VoiceDelegationRecord,
    run: Run,
    content: string,
    actions: VoiceTaskResultDeliveryActions,
    providerId: string | null,
    direct: boolean,
    rejected: boolean,
    spokenReceipt?: VoiceToolReceipt,
    evidence?: string
  ): Promise<void> {
    const taskStateStarted = performance.now();
    const records = direct ? [] : (await this.records(session)).map(current => current.id === record.id
      && current.revision === record.revision ? record : current);
    const currentTaskStatus = direct ? undefined : await this.taskStatusContext.build(session.identity, actions.currentTaskRecords(records));
    const taskStatePreparationMs = Math.round(performance.now() - taskStateStarted);
    const receiptDirection = spokenReceipt && !direct
      ? `Read this entire saved receipt aloud first, including every quantity and modifier: ${JSON.stringify(spokenReceipt.confirmation)}. Then give any additional requested information from the verified result without repeating the receipt. `
      : '';
    const exactReceipt = direct && spokenReceipt;
    const approvalDirection = record.approvalOffer
      ? 'Activity can resolve approvals silently. Never infer expiry or a decision from elapsed time or silence. '
      : '';
    let announcement = exactReceipt ? JSON.stringify(exactReceipt) : direct ? this.directReadback(content)
      : `GAIA task outcome: ${run.status}. ${receiptDirection}${approvalDirection}Report only this task’s verified result. Preserve its quantities, units and any requested explanation. Other-task references are historical. ${currentTaskStatus?.settledApprovalSummary ?? ''}
Verified result: ${this.text.truncate(content, 310)}`;
    if (evidence) {
      // Keep the requested answer intact. A partial fact could lose its qualifier.
      const supported = `${announcement}\nSupporting facts for follow-up questions only: ${JSON.stringify(evidence)}`;
      if (this.text.count(supported) <= 480) announcement = supported;
    }
    record.delivery = {
      state: 'sent', epoch: session.identity.epoch, commandId: `result:${record.id}:${session.identity.epoch}`,
      readbackAnchor: captureAdmissionEvidence(session.entries().filter(entry => entry.epoch === session.identity.epoch && entry.speaker === 'user').slice(-1))[0]
    };

    if (!await this.claimCurrentDelivery(session, record))
      return;
    if (spokenReceipt && (this.latestReceipts.get(session)?.get(spokenReceipt.resourceId) ?? 0) > spokenReceipt.revision) {
      record.delivery.state = 'superseded';
      record.resultDelivered = true;
      if (await this.claimCurrentDelivery(session, record)) this.diagnostics?.voice(record.runId, 'superseded');

      return;
    }

    if (currentTaskStatus)
      session.context('thinking', currentTaskStatus.context, null, `task-status:${record.delivery.commandId}`);

    const { id, completedAt } = run;
    const diagnostics = this.diagnostics;
    const observer: VoiceDeliveryObserver[] = diagnostics
      ? [state => diagnostics.voice(id, state, state === 'submitted' ? completedAt : undefined)] : [];

    session.context(
      exactReceipt ? 'receipt' : 'commentary',
      exactReceipt ? announcement : this.text.truncate(announcement, 480),
      providerId,
      record.delivery.commandId,
      'task_result',
      { task: record.id, speech: this.spokenOutcome(content, run.status), ...(rejected && { rejected }) },
      ...observer,
    );
    this.logger.info('Voice task result submitted', {
      sessionId: session.identity.sessionId,
      runId: run.id,
      delegationId: record.id,
      commandId: record.delivery.commandId,
      status: run.status,
      taskStatePreparationMs,
      taskStateContextTokens: currentTaskStatus ? this.text.count(currentTaskStatus.context) : 0,
      sinceRunUpdatedMs: Math.max(0, Date.now() - new Date(run.updatedAt).getTime())
    });
  }

  private spokenOutcome(content: string, status: Run['status']): string {
    // Keep internal directions, receipt envelopes and partial answers out of spoken results.
    if (status !== 'completed') return 'The task ' + status + '. Check Activity for details.';

    // Keep the answer (including a lack of access) when a short response
    // ends with a source link. Never speak the URL or truncate a quantity.
    const text = content.slice(0, 4097).trim()
      .replace(/\[([^\]\n]{1,120})\]\(https?:\/\/[^)\s]+\)/gi, '$1')
      .replace(/\*\*([^*\n]+)\*\*/g, '$1');
    if (content.length > 4096 || !text || text.length > 360 || /[`{}<>]|https?:\/\//i.test(text))
      return 'There’s an update to your task. Open Activity for the full result.';

    return text;
  }

  private records(session: VoiceDelegationSession) {
    return this.repository.delegations(session.identity.sessionId, session.identity.userId);
  }

  private resultProviderId(
    session: VoiceDelegationSession,
    task: VoiceDelegationRecord,
    records: VoiceDelegationRecord[]
  ): string | null {
    const offer = task.approvalOffer;
    if (offer?.accepted && offer.epoch === session.identity.epoch) {
      // The hosted call that proposed the task already received its approval question.
      // A new hosted call can carry consent, including after replacing the voice connection.
      const consent = records.find(record => {
        const decision = record.approvalDecision;
        return decision?.state === 'confirmed' && decision.action === 'approve' && !decision.childTarget
          && decision.epoch === offer.epoch && decision.runId === task.runId
          && decision.requestId === offer.requestId && decision.fingerprint === offer.fingerprint
          && voiceReplyTarget(session, record, 'approval') !== null;
      });

      if (consent) return voiceReplyTarget(session, consent, 'approval');
    }

    return voiceReplyTarget(session, task, 'task');
  }

  private async claimCurrentDelivery(session: VoiceDelegationSession, record: VoiceDelegationRecord): Promise<boolean> {
    try {
      await measureLatency(this.logger, 'dependency.repository.updateDelegation', {}, () => this.repository.updateDelegation(session.identity, record, { requireCurrentTask: true }));

      return true;
    } catch (error) {
      if (error instanceof VoiceStateConflictError)
        return false;

      throw error;
    }
  }
}
