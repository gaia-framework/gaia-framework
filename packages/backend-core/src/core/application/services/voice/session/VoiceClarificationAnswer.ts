import type { VoiceDelegationRecord } from '../../../../domain/models/voice/VoiceSession.js';

/** Expose only a settled failure for the latest answer to this exact task hold. */
export function failedClarificationAnswer(
  records: VoiceDelegationRecord[], taskId: string, holdId: string
): { commandId: string } | undefined {
  const answers = records.filter(record => record.clarificationTarget?.taskId === taskId
    && record.clarificationTarget.holdId === holdId);

  if (!answers.length || answers.some(record => !Number.isFinite(record.createdAt)))
    return undefined;

  const newestAt = Math.max(...answers.map(record => record.createdAt!));
  const latest = answers.filter(record => record.createdAt === newestAt);

  if (latest.length !== 1)
    return undefined;

  const answer = latest[0];

  if (answer.status !== 'superseded' || answer.requestReviewPending !== false
    || answer.intakeReview?.action !== 'needs_attention'
    || !answer.providerDelegationId.startsWith('gaia-text:'))
    return undefined;

  const commandId = answer.providerDelegationId.slice('gaia-text:'.length);

  return commandId ? { commandId } : undefined;
}
