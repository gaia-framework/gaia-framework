import type { MessageRecord, RunRecoveryResponse, RunResultResponse } from '@gaia-framework/browser-sdk';
import type { RecoverRunResponse, RunChatMessageContent, RunChatStreamResponse } from '../services/RunChatService';
import type { RunFailureNotice } from '../types';

/** Explicit parent updates are user-facing progress, independently of diagnostic intermediates. */
export const isTaskProgressContent = (item: { type?: unknown; contentItemId?: unknown }): boolean => (
  item.type === 'intermediate_text' && typeof item.contentItemId === 'string'
  && item.contentItemId.startsWith('subagent_update_')
);

export const retainIntermediateContent = (item: { type?: unknown; contentItemId?: unknown }, showIntermediateMessages?: boolean): boolean => (
  item.type !== 'intermediate_text' || showIntermediateMessages === true || isTaskProgressContent(item)
);

type RunResultWithError = RunResultResponse & {
  errorMessage?: string | null;
};

export const getSavedMessageMetadata = (
  message?: Pick<MessageRecord, 'conversationSources' | 'webSources' | 'voice'> | null,
) => ({
  ...(message?.conversationSources ? { conversationSources: message.conversationSources } : {}),
  ...(message?.webSources ? { webSources: message.webSources } : {}),
  ...(message?.voice ? { voice: message.voice } : {}),
});

type SavedMessageMetadata = Pick<MessageRecord, 'conversationSources' | 'webSources' | 'voice'>;

export const reconcileSavedMessageMetadata = (
  previous: SavedMessageMetadata,
  previousId: string | null | undefined,
  incoming: SavedMessageMetadata | null | undefined,
  incomingId: string | null | undefined,
) => {
  const sameMessage = !incomingId || incomingId === previousId;

  return {
    conversationSources: incoming || !sameMessage ? incoming?.conversationSources : previous.conversationSources,
    webSources: incoming?.webSources ?? (sameMessage ? previous.webSources ?? undefined : undefined),
    voice: incoming?.voice ?? (sameMessage ? previous.voice ?? undefined : undefined),
  };
};

export const getRecoverySnapshotMetadata = (snapshot: RunRecoveryResponse): SavedMessageMetadata => (
  snapshot.resultMessageId && snapshot.partialMessage?.messageId
    && snapshot.resultMessageId !== snapshot.partialMessage.messageId
    ? {}
    : getSavedMessageMetadata(snapshot.partialMessage)
);

export const getRecoveredMessageMetadata = (recovery: RecoverRunResponse) => getSavedMessageMetadata(
  reconcileSavedMessageMetadata(
    getRecoverySnapshotMetadata(recovery.snapshot),
    recovery.snapshot.resultMessageId ?? recovery.snapshot.partialMessage?.messageId,
    recovery.result?.message,
    recovery.result?.message?.id,
  ),
);

export const getRunResponseMetadata = (response: RunChatStreamResponse) => getSavedMessageMetadata(
  reconcileSavedMessageMetadata(
    response,
    response.resultMessageId,
    response.result?.message,
    response.result?.message?.id,
  ),
);

export const formatStoppedOutput = (partialOutputText?: string): string => {
  const trimmed = partialOutputText?.trim();

  if (!trimmed) {
    return 'Generation stopped.';
  }

  return trimmed;
};

export const createRunFailureNotice = (
  runId: string,
  source: unknown,
  retryDraft?: string,
): RunFailureNotice => {
  const record = source && typeof source === 'object' ? source as Record<string, unknown> : {};
  const nested = record.failure && typeof record.failure === 'object'
    ? record.failure as Record<string, unknown>
    : {};
  const code = readString(record.errorCode)
    ?? readString(record.code)
    ?? readString(nested.code)
    ?? 'ai_execution_failed';
  const hasTypedCode = readString(record.errorCode) !== undefined
    || readString(record.code) !== undefined
    || readString(nested.code) !== undefined;
  const message = readString(record.errorMessage)
    ?? readString(record.error)
    ?? readString(nested.message)
    ?? (hasTypedCode ? readString(record.message) : undefined)
    ?? 'GAIA could not complete this response. Please try again.';
  const retryable = readBoolean(record.errorRetryable)
    ?? readBoolean(record.retryable)
    ?? readBoolean(nested.retryable)
    ?? true;

  return {
    runId,
    code,
    message,
    retryable,
    createdAt: Date.now(),
    ...(retryDraft?.trim() ? { retryDraft } : {}),
  };
};

const readString = (value: unknown): string | undefined => (
  typeof value === 'string' && value.trim() ? value : undefined
);

const readBoolean = (value: unknown): boolean | undefined => (
  typeof value === 'boolean' ? value : undefined
);

export const getResultMessageContent = (
  result?: RunResultWithError | null,
): RunChatMessageContent[] => {
  if (Array.isArray(result?.message?.content)) {
    return result.message.content as RunChatMessageContent[];
  }

  return [];
};

export const getTextContent = (content: Array<{ type: string; text?: string }>): string => (
  content
    .filter((item) => item.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text)
    .join('')
);

export const buildRecoveredRunMessageContent = (
  recovery: RecoverRunResponse,
): RunChatMessageContent[] | null => {
  const result = recovery.result as RunResultWithError | null;
  const resultContent = getResultMessageContent(result);
  const orderedContentItems = Array.isArray(recovery.snapshot.partialMessage?.contentItems)
    ? recovery.snapshot.partialMessage.contentItems as RunChatMessageContent[]
    : [];
  const structuredContent = [...orderedContentItems];
  const recoveredText = getTextContent(structuredContent) || undefined;
  const partialContent: RunChatMessageContent[] = [...structuredContent];

  if (resultContent.length > 0 && ['completed', 'cancelled', 'failed'].includes(recovery.finalStatus)) {
    return resultContent;
  }

  if (recovery.finalStatus === 'completed') {
    if (resultContent.length > 0) {
      return resultContent;
    }

    if (partialContent.length > 0) {
      return partialContent;
    }

    return [{ type: 'text', text: 'No assistant message returned.' }];
  }

  if (recovery.finalStatus === 'cancelled') {
    return partialContent.length > 0
      ? partialContent
      : [{ type: 'text', text: formatStoppedOutput(recoveredText) }];
  }

  if (recovery.finalStatus === 'failed') {
    return structuredContent.length > 0 ? structuredContent : null;
  }

  return null;
};
