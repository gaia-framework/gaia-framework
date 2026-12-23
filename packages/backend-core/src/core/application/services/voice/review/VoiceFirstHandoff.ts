import type { VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoicePreparedReview } from './VoiceReviewContract.js';
import type { CreateVoiceRunRequest } from '../../../dtos/runs/CreateVoiceRunRequest.js';
import { voiceProposalHash } from '../../../../domain/models/voice/VoiceFirstToolProposal.js';

// A single assistant reply may arrive as several captions. Bind every fragment to the
// following user turn, including a reply the caller interrupted.
function orderedAssistantSpeech(entries: VoiceTranscriptEntry[]): boolean {
  let nextUserEnd: number | undefined;

  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.speaker === 'user') {
      nextUserEnd = entry.endMs;
    } else if (!entry.text.trim() || nextUserEnd === undefined || entry.startMs >= nextUserEnd) {
      return false;
    }
  }

  return true;
}

/** Bind the whole exchange so the selector can distinguish the caller’s words from the assistant’s reply. */
function handoffCaption({ record, capturedEntries, trigger, input }: VoicePreparedReview): CreateVoiceRunRequest['caption'] {
  const span = record.inputSpan;
  if (!span || !input.trim() || span.text !== input || span.messageId !== trigger.id) return;

  const parts = span.parts ?? [span];
  if (!parts.length || parts[0].entryId !== span.entryId || parts[0].messageId !== trigger.id
    || trigger.content.length !== 1 || trigger.content[0].type !== 'text' || trigger.content[0].text !== parts[0].text
    || parts.map(part => part.text).join('\n') !== input) return;

  const start = capturedEntries.findIndex(entry => entry.id === span.entryId);
  const last = capturedEntries.findIndex(entry => entry.id === parts.at(-1)?.entryId);
  if (start < 0 || last < start || capturedEntries.slice(last + 1).some(entry => entry.speaker === 'user')) return;

  const entries = capturedEntries.slice(start, last + 1);
  const users = entries.filter(entry => entry.speaker === 'user');
  if (users.length !== parts.length || new Set(entries.map(entry => entry.messageId)).size !== entries.length
    || entries.some(entry => entry.epoch !== record.epoch)
    || users.some((entry, i) => parts[i].start !== 0 || entry.id !== parts[i].entryId
      || entry.messageId !== parts[i].messageId || entry.text !== parts[i].text)) return;

  if (!orderedAssistantSpeech(entries)) return;

  const [first, ...following] = entries;

  return { entryId: first.id, revision: first.revision, ...(following.length ? {
    following: following.map(entry => ({ entryId: entry.id, messageId: entry.messageId, revision: entry.revision,
      ...(entry.speaker === 'assistant' && { assistantTextHash: voiceProposalHash(entry.text) }) }))
  } : {}) };
}

/** A second Client handoff may arrive as one spoken caption grows. It has no independent task yet. */
function freshHandoffWithinCaption(review: VoicePreparedReview, other: VoicePreparedReview['record']): boolean {
  const { record } = review;
  const span = record.inputSpan;
  if (other.status !== 'awaiting_context' || other.reviewScope !== 'delegated_request'
    || other.sessionId !== record.sessionId || other.epoch !== record.epoch || other.revision !== 0
    || other.runAdmitted !== false || other.requestReviewPending || other.requestContext || other.triggerMessageId
    || other.inputSpan || other.tentative || other.continuation || other.sourceProviderDelegationId
    || other.requestAnswerTarget || other.clarificationTarget || other.changedCaptionMessageId
    || other.providerDelegationId.startsWith('gaia-') || other.providerDelegationId.startsWith('responses:')
    || record.providerDelegationId.startsWith('responses:') || !span || span.parts?.length) return false;

  const entry = review.capturedEntries.find(item => item.id === span.entryId);

  return !!entry && entry.speaker === 'user' && entry.startMs <= record.offsetMs && record.offsetMs <= entry.endMs
    && entry.startMs <= other.offsetMs && other.offsetMs <= entry.endMs;
}

/** Fresh sibling reviews that can wait for the same caption to settle after a cancelled decision. */
export function siblingHandoffsWithinCaption(review: VoicePreparedReview): string[] {
  return review.records.filter(other => other.id !== review.record.id && freshHandoffWithinCaption(review, other))
    .map(other => other.id);
}

// A reconnect before anyone spoke is still the first turn. Inspect the whole live
// session, since the prepared span alone can omit earlier entries and completed work.
function firstTurnAfterReconnect(review: VoicePreparedReview): boolean {
  const { identity } = review.session;
  const { liveSession, record, records, taskRecords, tasks } = review;
  if (identity.epoch <= 1 || identity.delegationMode === 'responses'
    || liveSession.identity.sessionId !== identity.sessionId || record.sessionId !== identity.sessionId
    || liveSession.identity.epoch !== identity.epoch || liveSession.identity.generation !== identity.generation
    || liveSession.contextRevision !== review.revision || tasks.length || taskRecords.length
    || records.length !== 1 || records[0].id !== record.id || record.status !== 'awaiting_context'
    || record.runAdmitted || record.requestContext || record.resultDelivered || record.resolvedInput
    || record.consumedForIntake || record.continuation) return false;

  const entries = liveSession.entries();
  return entries[0]?.id === record.inputSpan?.entryId && entries[0]?.speaker === 'user'
    && entries.every(entry => entry.sessionId === identity.sessionId && entry.epoch === identity.epoch);
}

/** Only fresh provider delegations can propose the first tool. */
export function firstVoiceHandoff(review: VoicePreparedReview): CreateVoiceRunRequest | undefined {
  const { record, session, trigger, tasks } = review;
  const identity = session.identity;
  const span = record.inputSpan;
  if ((identity.epoch !== 1 && !firstTurnAfterReconnect(review))
    || record.epoch !== identity.epoch || record.reviewScope !== 'delegated_request'
    || record.changedCaptionMessageId || record.providerDelegationId.startsWith('gaia-') || record.tentative || record.requestReviewPending
    || record.clarificationTarget || record.requestAnswerTarget || record.sourceProviderDelegationId
    || tasks.some(task => task.run?.status !== 'completed' || task.hold || task.holds?.length || task.pendingApproval
      || task.childPendingApprovals?.length || task.childApprovalsOmitted)
    || review.records.some(other => other.id !== record.id && other.status !== 'completed'
      && !freshHandoffWithinCaption(review, other)
      && !(other.continuation?.readbackEntryId && other.continuation.readbackEntryId === span?.entryId
        && other.epoch === record.epoch && other.status === 'awaiting_context' && other.reviewScope === 'delegated_continuation'
        && !other.runAdmitted && !other.requestContext && !other.consumedForIntake))
  ) return undefined;

  const caption = handoffCaption(review);
  if (!caption || !trigger.id) return undefined;

  return {
    userId: identity.userId, conversationId: identity.conversationId, sessionId: identity.sessionId,
    runId: record.runId, taskId: record.taskId ?? record.id, triggerMessageId: trigger.id,
    caption,
    contextRevision: review.revision, taskRevision: record.taskRevision,
    model: identity.backendModels?.run, reasoningEffort: identity.backendModels?.runReasoningEffort,
    tools: identity.tools, supportsSubagents: identity.supportsSubagents === true
  };
}
