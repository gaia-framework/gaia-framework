import { Run } from '../../models/runs/Run.js';
import { RunEvent } from '../../models/runs/RunEvent.js';
import { RunRecoveryPartialMessage, RunRecoverySnapshot } from '../../models/runs/RunRecoverySnapshot.js';
import { RunRecoveryProjection } from '../../models/runs/RunRecoveryProjection.js';
import { restoreReasoningIdentities } from '../../models/messages/ContentItemGuards.js';
import type { ContentItem } from '../../models/messages/Message.js';
import { classifyStoredAIExecutionFailure } from '../../errors/AIExecutionFailure.js';
import { mergeToolInvocationContent } from '../../models/tools/ToolInvocationStatusPolicy.js';

export function createBaseRunRecoveryProjection(run: Run): RunRecoveryProjection {
  return {
    runId: run.id,
    conversationId: run.conversationId,
    status: run.status,
    statusDetail: run.statusDetail,
    latestSequence: 0,
    partialMessageId: null,
    partialContentItems: [],
    resultMessageId: run.resultMessageId ?? null,
    errorMessage: run.errorMessage ?? null,
    errorCode: run.errorCode ?? null,
    errorRetryable: run.errorRetryable ?? null,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    terminalAt: isTerminalStatus(run.status) ? run.completedAt ?? run.updatedAt : null,
  };
}

export function foldRunRecoveryProjection(
  projection: RunRecoveryProjection,
  run: Run,
  event: RunEvent,
): RunRecoveryProjection {
  const next: RunRecoveryProjection = {
    ...projection,
    conversationId: run.conversationId,
    status: run.status,
    statusDetail: run.statusDetail,
    latestSequence: event.sequence,
    resultMessageId: run.resultMessageId ?? projection.resultMessageId ?? null,
    errorMessage: run.errorMessage ?? projection.errorMessage ?? null,
    errorCode: run.errorCode ?? projection.errorCode ?? null,
    errorRetryable: run.errorRetryable ?? projection.errorRetryable ?? null,
    updatedAt: event.createdAt,
    terminalAt: isTerminalStatus(run.status) ? run.completedAt ?? event.createdAt : null,
  };

  if (event.type === 'run.waiting_for_voice_context' || event.type === 'run.waiting_for_subagents') {
    const content = asRecord(event.payload).contentItems;

    if (Array.isArray(content))
      for (const item of content as ContentItem[])
        next.partialContentItems = upsertContentItem(next.partialContentItems, item);

    return next;
  }

  if (event.type === 'message.delta') {
    const delta = readDelta(event);

    if (delta) {
      next.partialContentItems = appendTextDelta(
        next.partialContentItems,
        delta,
        readString(asRecord(event.payload).contentItemId) ?? 'gaia_text_1',
      );
    }

    return next;
  }

  if (event.type === 'message.intermediate.delta') {
    const contentItemId = readString(asRecord(event.payload).contentItemId);
    const text = readString(asRecord(event.payload).text);

    if (contentItemId && text) {
      next.partialContentItems = upsertContentItem(next.partialContentItems, {
        type: 'intermediate_text',
        contentItemId,
        text,
      });
    }

    return next;
  }

  if (event.type === 'message.reasoning_text.delta') {
    const delta = readDelta(event);
    const contentItemId = readString(asRecord(event.payload).contentItemId);

    if (delta) {
      next.partialContentItems = appendReasoningDelta(next.partialContentItems, delta, contentItemId);
    }

    return next;
  }

  if (event.type === 'message.reasoning_text.done') {
    const text = readString(asRecord(event.payload).text);
    const contentItemId = readString(asRecord(event.payload).contentItemId);

    if (text) {
      next.partialContentItems = upsertCompletedReasoningText(next.partialContentItems, text, contentItemId);
    }

    return next;
  }

  if (event.type === 'message.completed') {
    const completedMessage = readCompletedMessage(event);

    if (completedMessage) {
      next.partialMessageId = completedMessage.messageId ?? null;
      next.partialContentItems = completedMessage.contentItems;
    }

    return next;
  }

  if (event.type === 'message.tool_invocation.updated') {
    const contentItem = readToolInvocationContentItem(event);

    if (contentItem) {
      next.partialContentItems = upsertContentItem(next.partialContentItems, contentItem);
    }

    return next;
  }

  if (event.type === 'message.intermediate.completed') {
    const completedMessage = readCompletedMessage(event);

    if (completedMessage?.contentItems?.length) {
      for (const contentItem of completedMessage.contentItems) {
        next.partialContentItems = upsertContentItem(next.partialContentItems, contentItem);
      }
    }

    return next;
  }

  if (event.type === 'run.completed' || event.type === 'run.cancelled') {
    const payload = asRecord(event.payload);
    next.resultMessageId = readString(payload.resultMessageId) ?? next.resultMessageId ?? null;

    return next;
  }

  if (event.type === 'run.failed' || event.type === 'error') {
    const payload = asRecord(event.payload);
    const failure = classifyStoredAIExecutionFailure(readString(payload.code));
    next.errorMessage = failure.message;
    next.errorCode = failure.code;
    next.errorRetryable = failure.retryable;

    return next;
  }

  return next;
}

export function buildRunRecoveryProjectionFromSnapshot(
  run: Run,
  snapshot: RunRecoverySnapshot,
): RunRecoveryProjection {
  return {
    runId: run.id,
    conversationId: snapshot.conversationId,
    status: snapshot.status,
    statusDetail: snapshot.statusDetail,
    latestSequence: snapshot.latestSequence,
    partialMessageId: snapshot.partialMessage?.messageId ?? null,
    partialContentItems: snapshot.partialMessage?.contentItems ?? [],
    resultMessageId: snapshot.resultMessageId ?? null,
    errorMessage: snapshot.errorMessage ?? null,
    errorCode: snapshot.errorCode ?? null,
    errorRetryable: snapshot.errorRetryable ?? null,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    terminalAt: isTerminalStatus(snapshot.status) ? run.completedAt ?? run.updatedAt : null,
  };
}

export function buildRunRecoverySnapshotFromProjection(
  projection: RunRecoveryProjection,
): RunRecoverySnapshot {
  return {
    runId: projection.runId,
    conversationId: projection.conversationId,
    status: projection.status,
    ...(projection.statusDetail ? { statusDetail: projection.statusDetail } : {}),
    latestSequence: projection.latestSequence,
    partialMessage: buildPartialMessage(
      projection.partialMessageId ?? null,
      restoreReasoningIdentities(projection.partialContentItems ?? []),
    ),
    resultMessageId: projection.resultMessageId ?? null,
    errorMessage: projection.errorMessage ?? null,
    errorCode: projection.errorCode ?? null,
    errorRetryable: projection.errorRetryable ?? null,
  };
}

export function createMinimalRunRecoverySnapshot(run: Run): RunRecoverySnapshot {
  return {
    runId: run.id,
    conversationId: run.conversationId,
    status: run.status,
    ...(run.statusDetail ? { statusDetail: run.statusDetail } : {}),
    latestSequence: 0,
    partialMessage: null,
    resultMessageId: run.resultMessageId ?? null,
    errorMessage: run.errorMessage ?? null,
    errorCode: run.errorCode ?? null,
    errorRetryable: run.errorRetryable ?? null,
  };
}

export function isProjectionFreshForRun(
  projection: RunRecoveryProjection,
  run: Run,
): boolean {
  return (
    projection.status === run.status &&
    (projection.statusDetail ?? null) === (run.statusDetail ?? null) &&
    (projection.resultMessageId ?? null) === (run.resultMessageId ?? null) &&
    (projection.errorMessage ?? null) === (run.errorMessage ?? null)
    && (projection.errorCode ?? null) === (run.errorCode ?? null)
    && (projection.errorRetryable ?? null) === (run.errorRetryable ?? null)
  );
}

function buildPartialMessage(
  messageId: string | null,
  contentItems: ContentItem[],
): RunRecoveryPartialMessage | null {
  if (!messageId && contentItems.length === 0) {
    return null;
  }

  return {
    messageId,
    contentItems,
  };
}

function readDelta(event: RunEvent): string {
  const payload = asRecord(event.payload);

  return readString(payload.delta) ?? '';
}

function readCompletedMessage(event: RunEvent): RunRecoveryPartialMessage | null {
  const payload = asRecord(event.payload);
  const message = asRecord(payload.message);
  const content = Array.isArray(message.content) ? message.content : [];
  const messageId = readString(message.id) ?? null;
  const contentItems = content as ContentItem[];

  if (!messageId && contentItems.length === 0) {
    return null;
  }

  return {
    messageId,
    contentItems,
  };
}

function readToolInvocationContentItem(event: RunEvent): ContentItem | null {
  const payload = asRecord(event.payload);
  const contentItem = asRecord(payload.toolInvocation);

  if (contentItem.type !== 'tool_invocation') {
    return null;
  }

  return contentItem as unknown as ContentItem;
}

function upsertContentItem(contentItems: ContentItem[], contentItem: ContentItem): ContentItem[] {
  if (contentItem.type === 'reasoning_text') {
    // Wait checkpoints replay the visible prefix, including summaries already streamed.
    if (!contentItem.contentItemId && contentItems.some(item =>
      item.type === 'reasoning_text' && !item.contentItemId && item.text === contentItem.text)) return contentItems;
    return upsertCompletedReasoningText(contentItems, contentItem.text, contentItem.contentItemId);
  }

  if (contentItem.type !== 'tool_invocation' && contentItem.type !== 'intermediate_text' && contentItem.type !== 'text') {
    return contentItems;
  }

  if ((contentItem.type === 'intermediate_text' || contentItem.type === 'text') && !contentItem.contentItemId) {
    return [...contentItems, contentItem];
  }

  const index = contentItems.findIndex((item) => (
    (contentItem.type === 'tool_invocation' && item.type === 'tool_invocation'
      && item.toolInvocationId === contentItem.toolInvocationId)
    || ((contentItem.type === 'intermediate_text' || contentItem.type === 'text')
      && (item.type === 'intermediate_text' || item.type === 'text')
      && item.contentItemId === contentItem.contentItemId)
  ));

  if (index < 0) {
    return [...contentItems, contentItem];
  }

  return contentItems.map((item, itemIndex) => {
    if (itemIndex !== index)
      return item;

    return item.type === 'tool_invocation' && contentItem.type === 'tool_invocation'
      ? mergeToolInvocationContent(item, contentItem)
      : contentItem;
  });
}

function appendTextDelta(contentItems: ContentItem[], delta: string, contentItemId: string): ContentItem[] {
  const itemIndex = contentItems.findIndex((item) => item.type === 'text' && item.contentItemId === contentItemId);

  if (itemIndex < 0) {
    return [...contentItems, { type: 'text', contentItemId, text: delta }];
  }

  const existingTextItem = contentItems[itemIndex] as ContentItem & { type: 'text'; text: string };

  return contentItems.map((item, index) => index === itemIndex
    ? { type: 'text', contentItemId, text: `${existingTextItem.text}${delta}` }
    : item);
}

function appendReasoningDelta(contentItems: ContentItem[], delta: string, contentItemId?: string): ContentItem[] {
  if (contentItemId) {
    const itemIndex = contentItems.findIndex((item) => item.type === 'reasoning_text'
      && item.contentItemId === contentItemId);

    if (itemIndex < 0) {
      return [...contentItems, { type: 'reasoning_text', contentItemId, text: delta }];
    }

    const existingReasoningItem = contentItems[itemIndex] as ContentItem & { type: 'reasoning_text'; text: string };

    return contentItems.map((item, index) => index === itemIndex
      ? { type: 'reasoning_text', contentItemId, text: `${existingReasoningItem.text}${delta}` }
      : item);
  }

  const lastItem = contentItems[contentItems.length - 1];

  if (lastItem?.type !== 'reasoning_text') {
    return [...contentItems, { type: 'reasoning_text', text: delta }];
  }

  return contentItems.map((item, itemIndex) => itemIndex === contentItems.length - 1
    ? { type: 'reasoning_text', text: `${lastItem.text}${delta}` }
    : item);
}

function upsertCompletedReasoningText(contentItems: ContentItem[], text: string, contentItemId?: string): ContentItem[] {
  if (contentItemId) {
    const itemIndex = contentItems.findIndex((item) => item.type === 'reasoning_text'
      && item.contentItemId === contentItemId);

    if (itemIndex < 0) {
      return [...contentItems, { type: 'reasoning_text', contentItemId, text }];
    }

    return contentItems.map((item, index) => index === itemIndex
      ? { type: 'reasoning_text', contentItemId, text }
      : item);
  }

  return [...contentItems, { type: 'reasoning_text', text }];
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  return value as Record<string, unknown>;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function isTerminalStatus(status: Run['status']): boolean {
  return ['completed', 'failed', 'cancelled'].includes(status);
}
