import { randomUUID } from 'node:crypto';
import type { VoiceDelegationRecord, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoicePendingRequest, VoiceRequestContext, VoiceRequestEvidence } from '../../../../domain/models/voice/VoiceRequestContext.js';
import type { VoiceTaskIntent } from '../review/VoiceTaskIntentResolver.js';
import type { Message } from '../../../../domain/models/messages/Message.js';
import { VoiceStateConflictError } from '../../../../domain/errors/VoiceStateConflictError.js';
import { spanIsCurrent } from '../review/VoiceReviewInput.js';

const unresolved = new Set(['collecting', 'awaiting_clarification', 'needs_attention']);
export const MAX_REQUEST_CONTEXT_CHARACTERS = 24_000;

export function pendingRequestRecords(records: readonly VoiceDelegationRecord[]): VoiceDelegationRecord[] {
  return records.filter(record => record.requestContext && unresolved.has(record.requestContext.state));
}

export function publicRequest(record: VoiceDelegationRecord): VoicePendingRequest {
  const context = record.requestContext!;

  return {
    id: context.id,
    revision: context.revision,
    state: context.state,
    summary: context.summary,
    displayName: context.displayName,
    originMessageId: context.originMessageId ?? record.triggerMessageId,
    question: context.question,
    ...(record.runAdmitted === true ? { runId: record.runId } : {})
  };
}

export function requestEvidenceIsCurrent(
  evidence: VoiceRequestEvidence,
  entries: readonly VoiceTranscriptEntry[]
): boolean {
  return !evidence.spans
    || evidence.spans.every(span => spanIsCurrent({ ...span, messageId: evidence.messageId, endMs: 0 }, entries));
}

export function requestModelContext(
  records: readonly VoiceDelegationRecord[],
  entries: readonly VoiceTranscriptEntry[],
  addressedRequestId?: string
) {
  let remaining = MAX_REQUEST_CONTEXT_CHARACTERS;
  const pending = pendingRequestRecords(records);
  const selected = [
    ...pending.filter(record => record.id === addressedRequestId),
    ...pending.filter(record => record.id !== addressedRequestId).slice(-16)
  ];

  return selected.map(record => {
    const request = record.requestContext!;
    const size = request.evidence.reduce((size, item) => size + item.text.length, 0);
    const oversized = size > remaining;

    if (!oversized)
      remaining -= size;

    return {
      ...request,
      otherPendingRequests: pending.length - selected.length,
      evidence: request.evidence.map(item => ({
        id: item.id,
        messageId: item.messageId,
        contextRevision: item.contextRevision,
        mediaIds: item.mediaIds,
        // Retain the complete canonical evidence in storage. A bounded model context explicitly
        // marks reconstruction unavailable, rather than silently dropping the original request.
        text: oversized ? undefined : item.text,
        requiresRestatement: oversized,
        replaced: !requestEvidenceIsCurrent(item, entries)
      }))
    };
  });
}

export function captureRequestEvidence(
  review: VoiceDelegationRecord,
  trigger: Message,
  input: string,
  characters: number,
  revision: number
): VoiceRequestEvidence {
  let remaining = characters;
  const spans = review.inputSpan ? (review.inputSpan.parts ?? [review.inputSpan]).flatMap(part => {
    const text = part.text.slice(0, Math.max(0, remaining));
    remaining -= text.length + 1;

    return text ? [
      {
        entryId: part.entryId,
        start: part.start,
        text,
        prefixHash: part.prefixHash
      }
    ] : [];
  }) : undefined;

  return {
    id: review.id,
    messageId: trigger.id!,
    contextRevision: revision,
    text: input.slice(0, characters),
    spans,
    mediaIds: trigger.content.flatMap(item => item.type === 'image' && item.mediaId ? [item.mediaId] : [])
  };
}

export function stageRequestSourceResolution(
  review: VoiceDelegationRecord,
  records: readonly VoiceDelegationRecord[],
  intent: VoiceTaskIntent,
  evidence: VoiceRequestEvidence
): void {
  const target = intent.sourceRequestTarget;

  if (!target)
    return;

  const source = records.find(record => record.id === target.requestId)?.requestContext;

  if (!source || !unresolved.has(source.state) || source.revision !== target.expectedRevision || source.id === review.id
    || review.requestAnswerTarget || intent.requestTarget || !intent.taskId)
    throw new VoiceStateConflictError('task_revision');

  const selected = [...source.evidence, evidence].filter(item => intent.supportingEvidenceIds?.includes(item.id));

  if (!selected.some(item => item.id === evidence.id) || !selected.some(item => item.id !== evidence.id))
    throw new Error('Retained source evidence is required');
  if (['approve', 'reject'].includes(intent.action) && selected.some(item => item.messageId !== evidence.messageId))
    throw new Error('Approval source must belong to the current user message');

  review.requestSourceResolution = {
    ...target,
    evidence,
    supportingEvidenceIds: intent.supportingEvidenceIds!,
    mediaIds: [...new Set(selected.flatMap(item => item.mediaIds))],
    earliestContextRevision: Math.min(...selected.map(item => item.contextRevision))
  };
}

/** Model interpretation supplies meaning. These checks only enforce identity, evidence and transitions. */
export function applyRequestProposal(
  review: VoiceDelegationRecord,
  records: readonly VoiceDelegationRecord[],
  intent: VoiceTaskIntent,
  evidence: VoiceRequestEvidence
): VoiceDelegationRecord | undefined {
  const target = intent.requestTarget;

  if (!target && (intent.taskId || !['new', 'pending', 'clarify'].includes(intent.action)))
    return undefined;

  const existing = target ? records.find(item => item.id === target.requestId) : undefined;

  if (target && (!existing?.requestContext || !unresolved.has(existing.requestContext.state)
    || existing.requestContext.revision !== target.expectedRevision))
    throw new VoiceStateConflictError('task_revision');
  if (target && ['approve', 'reject'].includes(intent.action))
    throw new Error('Request clarification cannot grant tool approval');
  if (review.requestAnswerTarget && (review.requestAnswerTarget.requestId !== target?.requestId
    || review.requestAnswerTarget.expectedRevision !== target.expectedRevision
    || existing?.requestContext?.question?.id !== review.requestAnswerTarget.questionId))
    throw new VoiceStateConflictError('task_revision');

  const request = existing ? structuredClone(existing) : review;
  const prior = request.requestContext;
  const context: VoiceRequestContext = {
    id: request.id,
    revision: (prior?.revision ?? 0) + 1,
    state: prior?.state ?? 'collecting',
    summary: prior?.summary ?? evidence.text.slice(0, 500),
    evidence: [...(prior?.evidence ?? []), evidence],
    lastReviewedInputRevision: evidence.contextRevision,
    question: prior?.question,
    instruction: prior?.instruction,
    followUpTaskId: prior?.followUpTaskId ?? intent.followUpTaskId
  };
  context.originMessageId = prior?.originMessageId ?? evidence.messageId;
  context.displayName = intent.requestGoal ?? prior?.displayName;
  context.questionAnnouncement = prior?.questionAnnouncement;

  if (intent.action === 'new' || intent.action === 'correct') {
    if (!intent.resolvedInstruction?.trim())
      throw new Error('A complete resolved request instruction is required');

    context.instruction = intent.resolvedInstruction.trim();
    context.summary = context.instruction.slice(0, 500);
    context.supportingEvidenceIds = intent.supportingEvidenceIds;
    context.mediaIds = [
      ...new Set(context.evidence.filter(item => intent.supportingEvidenceIds?.includes(item.id))
        .flatMap(item => item.mediaIds))
    ];
    context.state = 'accepted_for_dispatch';
    context.question = undefined;
    request.firstToolProposal = intent.action === 'new' ? intent.firstToolProposal : undefined;
    request.acceptedInput = context.instruction;
    request.status = 'claimed';
    request.resultDelivered = false;
  } else {
    request.status = 'completed';
    request.resultDelivered = false;

    if (intent.action === 'cancel') {
      context.state = 'cancelled';
      context.question = undefined;
    }
    else if (intent.action === 'none') {
      context.state = 'resolved';
      context.question = undefined;
    }
    else if (intent.action === 'clarify') {
      context.state = 'awaiting_clarification';

      if (intent.reuseQuestionId && context.question?.id !== intent.reuseQuestionId)
        throw new VoiceStateConflictError('task_revision');
      if (context.question && intent.reuseQuestionId && intent.questionMessageId)
        context.question = { ...context.question, source: 'live', messageId: intent.questionMessageId };

      if (!intent.reuseQuestionId && (!context.question || context.question.text !== intent.clarification)) {
        context.question = {
          id: randomUUID(),
          text: intent.clarification ?? 'Please clarify this request.',
          source: intent.questionMessageId ? 'live' as const : 'backend' as const,
          messageId: intent.questionMessageId
        };
        context.questionAnnouncement = undefined;
      }
    }
  }

  request.requestContext = context;

  request.requestId = request.id;
  request.requestReviewPending = false;
  request.triggerMessageId ??= evidence.messageId;
  request.contextRevision = evidence.contextRevision;
  request.reviewedContextRevision = evidence.contextRevision;

  if (request.id !== review.id) {
    review.requestId = request.id;
    review.requestReviewPending = false;
    review.status = 'completed';
    review.resultDelivered = true;
  }

  return request;
}
