import type { VoiceContextKind, VoiceTaskAnnouncement } from '../../../../domain/ports/speech/VoiceProvider.js';
import type { VoiceDelegationRecord, VoiceIdentity, VoiceImageReceipt, VoiceSessionRecord, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';

/** Receipt time of the user revision committed by a transcript batch. */
export interface PersistedVoiceInput {
  revision: number;
  receivedAtMonotonic: number;
}

export interface VoiceDelegationSession {
  readonly identity: VoiceIdentity & Pick<VoiceSessionRecord, 'tools' | 'clientTransport'>;
  readonly contextRevision: number;
  imageReceipt?(receipt: VoiceImageReceipt): void;
  entries(): VoiceTranscriptEntry[];
  context(
    kind: Exclude<VoiceContextKind, 'instructions'>,
    content: string,
    delegationId: string | null,
    commandId: string,
    presentation?: 'task_result',
    announcement?: VoiceTaskAnnouncement
  ): void;
  emit(type: string, payload: Record<string, unknown>): void;
}

function delegationId(record: VoiceDelegationRecord): string {
  return record.sourceProviderDelegationId ?? record.providerDelegationId;
}

/** Only a function in the current connection can receive a correlated approval question. */
export function voiceReplyTarget(
  session: VoiceDelegationSession,
  record: VoiceDelegationRecord,
  kind: 'task' | 'approval' | 'child-approval'
): string | null {
  const id = delegationId(record);

  if (record.epoch !== session.identity.epoch || id.startsWith('gaia-'))
    return null;

  if (kind === 'task' || id.startsWith('function:'))
    return id;

  // Responses retains its parent call while child approvals use session commentary.
  return kind === 'approval' && id.startsWith('responses:') ? id : null;
}

/** The coordinator schedules the remaining words under the original provider handoff. */
export function voiceReviewHasRemainder(record: VoiceDelegationRecord): boolean {
  return record.reviewScope === 'delegated_request' && !!record.admissionEvidence?.length
    && !record.tentative && record.consumedCharacters !== undefined
    && !!record.inputSpan?.text.slice(record.consumedCharacters).trim();
}

/** The transcript reviewer may have already handled a decision when the provider calls. */
export function settleReviewedFunction(session: VoiceDelegationSession, record: VoiceDelegationRecord, incomplete = false): void {
  const providerId = record.providerDelegationId.startsWith('gaia-delegated:')
    ? record.sourceProviderDelegationId : record.providerDelegationId;

  if (record.reviewScope !== 'delegated_request' || record.epoch !== session.identity.epoch
    || !providerId?.startsWith('function:') || voiceReviewHasRemainder(record)) return;

  if (incomplete) {
    session.context('commentary', 'I need the full request before I can start that task. Could you repeat it?',
      providerId, `task-incomplete:${record.id}`);
    return;
  }

  session.context('thinking', 'This input was already reviewed.', providerId, `task-consumed:${record.id}`);
}

export function voiceApprovalAudit(task: VoiceDelegationRecord, decision: VoiceDelegationRecord) {
  // A transcript-only decision may carry an internal ID even when the proposal used a function.
  const viaFunction = [task, decision].some(record => delegationId(record).startsWith('function:'));

  return { source: 'realtime' as const, clientClass: viaFunction ? 'live-voice' : 'gpt-live-voice' };
}
