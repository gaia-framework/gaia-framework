import { chatAttachmentKind } from '../utils/chatAttachments';
import React, { useState } from 'react';
import type { ReactNode } from 'react';
import type {
  ChatContentItem as MessageContentItem,
  ChatMessage,
  Image,
  RunFailureNotice,
  ToolInvocationContentItem,
} from '../types';
import { placeSavedVoiceMessage } from '../utils/voice/placeSavedVoiceMessage';
import { normalizeImageUrl } from '../utils/imageUtils';
import logger from '../utils/logger';
import { MessagesContext } from './MessagesContext';
import { mergeToolInvocation } from '../utils/toolInvocationState';
import { hasViewableWebSources } from '../utils/messageWebSources';
import { reconcileSavedMessageMetadata } from '../utils/runMessageUtils';

const areContentItemsEqual = (
  left: MessageContentItem[],
  right: MessageContentItem[]
) => {
  if (left.length !== right.length) {
    return false;
  }

  return left.every((item, index) => {
    const other = right[index];
    return JSON.stringify(item) === JSON.stringify(other);
  });
};

const findLastStreamingAssistantIndex = (messages: ChatMessage[]) => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'assistant' && message.isStreaming) {
      return index;
    }
  }

  return -1;
};

const matchesCompletionIdentity = (message: ChatMessage, options?: { messageId?: string; runId?: string }) => (
  !(options?.messageId && message.id && options.messageId !== message.id)
  && !(options?.runId && message.runId && options.runId !== message.runId)
);

const findCompletionStreamingAssistantIndex = (messages: ChatMessage[], options?: { messageId?: string; runId?: string }) => (
  findLastMessageIndex(messages, message => message.role === 'assistant' && Boolean(message.isStreaming) && matchesCompletionIdentity(message, options))
);

const findLastMessageIndex = (
  messages: ChatMessage[],
  predicate: (message: ChatMessage, index: number) => boolean,
) => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (predicate(messages[index], index)) return index;
  }
  return -1;
};

const hasRealtimeRowIdentity = (message: ChatMessage) => (
  Boolean(message.realtime?.source?.entryId || message.realtime?.source?.timelineItemId)
);

const findPromotableLocalAssistantIndex = (
  messages: ChatMessage[],
  options?: { messageId?: string; runId?: string } & RealtimeTimelineOptions,
) => {
  if (!options?.messageId || hasRealtimeMetadata(getRealtimeMetadata(options))) {
    return -1;
  }

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];

    if (message.role === 'user') {
      return -1;
    }

    if (message.role !== 'assistant') {
      continue;
    }

    return !message.id && !hasRealtimeRowIdentity(message) && matchesCompletionIdentity(message, options) ? index : -1;
  }

  return -1;
};

interface RealtimeTimelineOptions {
  messageId?: string;
  voice?: Exclude<ChatMessage['voice'], undefined>;
  sessionId?: string;
  turnId?: string;
  entryId?: string;
  entryIndex?: number;
  previousEntryId?: string | null;
  timelineItemId?: string;
  previousItemId?: string | null;
  contentItemId?: string;
  receivedSequence?: number;
  sequence?: number;
}

const hasRealtimeMetadata = (metadata?: RealtimeTimelineOptions): metadata is RealtimeTimelineOptions & ({ entryId: string } | { timelineItemId: string }) => (
  typeof metadata?.entryId === 'string' || typeof metadata?.timelineItemId === 'string'
);

const getRealtimeMetadata = (options?: RealtimeTimelineOptions): RealtimeTimelineOptions => ({
  ...(typeof options?.messageId === 'string' && hasRealtimeMetadata(options) ? { messageId: options.messageId } : {}),
  ...(options?.voice ? { voice: options.voice } : {}),
  ...(options?.voice?.kind === 'spoken' && typeof options.sequence === 'number' ? { sequence: options.sequence } : {}),
  ...(typeof options?.sessionId === 'string' ? { sessionId: options.sessionId } : {}),
  ...(typeof options?.turnId === 'string' ? { turnId: options.turnId } : {}),
  ...(typeof options?.entryId === 'string' ? { entryId: options.entryId } : {}),
  ...(typeof options?.entryIndex === 'number' ? { entryIndex: options.entryIndex } : {}),
  ...(typeof options?.previousEntryId === 'string' || options?.previousEntryId === null ? { previousEntryId: options.previousEntryId } : {}),
  ...(typeof options?.timelineItemId === 'string' ? { timelineItemId: options.timelineItemId } : {}),
  ...(typeof options?.previousItemId === 'string' || options?.previousItemId === null ? { previousItemId: options.previousItemId } : {}),
  ...(typeof options?.contentItemId === 'string' ? { contentItemId: options.contentItemId } : {}),
  ...(typeof options?.receivedSequence === 'number' ? { receivedSequence: options.receivedSequence } : {}),
});

const getMessageRealtimeMetadata = (message: ChatMessage): RealtimeTimelineOptions | undefined => {
  const source = message.realtime?.source;

  if (!source) {
    return undefined;
  }

  return {
    ...(typeof source.sessionId === 'string' ? { sessionId: source.sessionId } : {}),
    ...(typeof source.turnId === 'string' ? { turnId: source.turnId } : {}),
    ...(typeof source.entryId === 'string' ? { entryId: source.entryId } : {}),
    ...(typeof source.timelineItemId === 'string' ? { timelineItemId: source.timelineItemId } : {}),
    ...(typeof message.realtimePreviousItemId === 'string' || message.realtimePreviousItemId === null ? { previousItemId: message.realtimePreviousItemId } : {}),
    ...(typeof source.contentItemId === 'string' ? { contentItemId: source.contentItemId } : {}),
  };
};

const toMessageRealtime = (metadata?: RealtimeTimelineOptions): Pick<ChatMessage, 'id' | 'sequence' | 'voice' | 'isStreaming' | 'realtime' | 'realtimeReceivedSequence' | 'realtimePreviousItemId'> => (
  metadata && Object.keys(metadata).length > 0
    ? {
        ...(metadata.messageId ? { id: metadata.messageId } : {}),
        ...(metadata.sequence !== undefined ? { sequence: metadata.sequence } : {}),
        ...(metadata.voice ? { voice: metadata.voice } : {}),
        // Live captions are revisable entries, not pending turn-based responses.
        ...(metadata.voice?.kind === 'spoken' ? { isStreaming: false } : {}),
        realtime: {
          source: {
            sessionId: metadata.sessionId,
            turnId: metadata.turnId,
            entryId: metadata.entryId,
            timelineItemId: metadata.timelineItemId,
            contentItemId: metadata.contentItemId,
          },
        },
        ...(typeof metadata.previousItemId === 'string' || metadata.previousItemId === null ? { realtimePreviousItemId: metadata.previousItemId } : {}),
        ...(typeof metadata.receivedSequence === 'number' ? { realtimeReceivedSequence: metadata.receivedSequence } : {}),
      }
    : {}
);

const isSameRealtimeMessage = (message: ChatMessage, metadata?: RealtimeTimelineOptions, role?: ChatMessage['role']) => {
  if (!metadata) {
    return false;
  }

  if (role && message.role !== role) {
    return false;
  }

  if (metadata.messageId && message.id === metadata.messageId) return true;

  const messageMetadata = getMessageRealtimeMetadata(message);

  if (metadata.entryId && messageMetadata?.entryId === metadata.entryId) {
    return true;
  }

  if (metadata.timelineItemId && messageMetadata?.timelineItemId === metadata.timelineItemId) {
    return true;
  }

  return false;
};

const findRealtimeMessageIndex = (messages: ChatMessage[], metadata?: RealtimeTimelineOptions, role?: ChatMessage['role']) => (
  messages.findIndex((message) => isSameRealtimeMessage(message, metadata, role))
);

const findExactRealtimeMessageIndex = (messages: ChatMessage[], metadata?: RealtimeTimelineOptions, role?: ChatMessage['role']) => (
  messages.findIndex((message) => {
    if ((!metadata?.entryId && !metadata?.timelineItemId) || (role && message.role !== role)) {
      return false;
    }

    if (metadata.messageId && message.id === metadata.messageId) return true;

    const messageMetadata = getMessageRealtimeMetadata(message);

    return Boolean(
      metadata.entryId
        ? messageMetadata?.entryId === metadata.entryId
        : messageMetadata?.timelineItemId === metadata.timelineItemId
    );
  })
);

const compareMessageToRealtimeMetadata = (message: ChatMessage, metadata: RealtimeTimelineOptions) => {
  const messageSequence = (message as ChatMessage & { realtimeReceivedSequence?: number }).realtimeReceivedSequence;

  if (typeof messageSequence !== 'number' || typeof metadata.receivedSequence !== 'number') {
    return 0;
  }

  return messageSequence - metadata.receivedSequence;
};

const isSameRealtimeSession = (message: ChatMessage, metadata: RealtimeTimelineOptions) => {
  const messageMetadata = getMessageRealtimeMetadata(message);
  return typeof metadata.sessionId === 'string' && messageMetadata?.sessionId === metadata.sessionId;
};

const findLastVisibleMessageIndex = (messages: ChatMessage[]) => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const hasText = message.content.some((item) => (
      (item.type === 'text' || item.type === 'intermediate_text')
      && Boolean(item.text?.trim())
    ));
    const hasMediaOrTool = message.content.some((item) => !['text', 'intermediate_text'].includes(item.type));

    if (hasText || hasMediaOrTool || Boolean(message.reasoningText?.trim())) {
      return index;
    }
  }

  return -1;
};

const belongsToRealtimeInteraction = (
  message: ChatMessage,
  metadata: RealtimeTimelineOptions,
) => {
  const messageMetadata = getMessageRealtimeMetadata(message);
  return Boolean(
    metadata.sessionId
    && metadata.turnId
    && messageMetadata?.sessionId === metadata.sessionId
    && messageMetadata.turnId === metadata.turnId
  );
};

const findInsertionIndexAfterRealtimeInteraction = (
  messages: ChatMessage[],
  anchorIndex: number,
) => {
  const anchorMetadata = getMessageRealtimeMetadata(messages[anchorIndex]);

  if (!anchorMetadata?.turnId || !anchorMetadata.sessionId) {
    return anchorIndex + 1;
  }

  let insertionIndex = anchorIndex + 1;

  for (let index = anchorIndex + 1; index < messages.length; index += 1) {
    if (belongsToRealtimeInteraction(messages[index], anchorMetadata)) {
      insertionIndex = index + 1;
    }
  }

  return insertionIndex;
};

const findRealtimeInsertionIndex = (messages: ChatMessage[], metadata?: RealtimeTimelineOptions, role?: ChatMessage['role']) => {
  if (!hasRealtimeMetadata(metadata)) {
    return -1;
  }

  // Entry-created events may not yet carry a timeline item. Two absent IDs
  // do not establish a parent/child relationship with saved history.
  if (typeof metadata.timelineItemId === 'string' && metadata.timelineItemId.length > 0) {
    const childIndex = messages.findIndex((message) => (
      message.realtimePreviousItemId === metadata.timelineItemId
    ));
    if (childIndex !== -1) {
      return childIndex;
    }
  }

  if (typeof metadata.previousItemId === 'string') {
    const previousItemIndex = messages.findIndex((message) => (
      getMessageRealtimeMetadata(message)?.timelineItemId === metadata.previousItemId
    ));
    if (previousItemIndex !== -1) {
      return findInsertionIndexAfterRealtimeInteraction(messages, previousItemIndex);
    }
  }

  if (role === 'assistant' && typeof metadata.turnId === 'string') {
    let interactionIndex = -1;

    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const messageMetadata = getMessageRealtimeMetadata(messages[index]);
      if (
        messageMetadata?.sessionId === metadata.sessionId
        && messageMetadata?.turnId === metadata.turnId
      ) {
        interactionIndex = index;
        break;
      }
    }

    if (interactionIndex !== -1) {
      return interactionIndex + 1;
    }
  }

  const laterRealtimeIndex = messages.findIndex((message) => (
    hasRealtimeMetadata(getMessageRealtimeMetadata(message))
    && isSameRealtimeSession(message, metadata)
    && compareMessageToRealtimeMetadata(message, metadata) > 0
  ));

  if (laterRealtimeIndex !== -1) {
    return laterRealtimeIndex;
  }

  if (typeof metadata.previousItemId === 'string') {
    const lastVisibleMessageIndex = findLastVisibleMessageIndex(messages);
    return lastVisibleMessageIndex === -1 ? -1 : lastVisibleMessageIndex + 1;
  }

  return -1;
};

const insertRealtimeMessage = (messages: ChatMessage[], message: ChatMessage, metadata?: RealtimeTimelineOptions) => {
  const insertionIndex = findRealtimeInsertionIndex(messages, metadata, message.role);

  if (insertionIndex === -1) {
    return [...messages, message];
  }

  return [
    ...messages.slice(0, insertionIndex),
    message,
    ...messages.slice(insertionIndex),
  ];
};

const getContentType = (options?: { contentType?: 'text' | 'intermediate_text' }) => {
  return options?.contentType ?? 'text';
};

const withoutEmptyTextPlaceholders = (content: MessageContentItem[]) => (
  content.filter((item) => item.type !== 'text' || Boolean(item.text?.trim()))
);

const normalizeRepresentedText = (text?: string) => (text ?? '').replace(/\s+/g, ' ').trim();

const isTextRepresentedByText = (candidateText: string | undefined, representativeText: string | undefined) => {
  const candidate = normalizeRepresentedText(candidateText);
  const representative = normalizeRepresentedText(representativeText);

  if (!candidate || !representative) {
    return false;
  }

  return representative === candidate || representative.includes(candidate);
};

const withoutIntermediateTextRepresentedByFinalText = (content: MessageContentItem[]) => {
  const finalTextItems = content.filter((item): item is MessageContentItem & { type: 'text'; text: string } => (
    item.type === 'text' && Boolean(item.text?.trim())
  ));

  if (finalTextItems.length === 0) {
    return content;
  }

  return content.filter((item) => {
    if (item.type !== 'intermediate_text') {
      return true;
    }

    return !finalTextItems.some((finalTextItem) => isTextRepresentedByText(item.text, finalTextItem.text));
  });
};

const normalizeIntermediateText = (text?: string) => (text ?? '').replace(/\s+/g, ' ').trim();

const isReasoningTextAlreadyRepresented = (content: MessageContentItem[], reasoningText: string) => {
  const normalizedReasoningText = reasoningText.trim();

  if (!normalizedReasoningText) {
    return true;
  }

  return content.some((item) => {
    if (item.type !== 'reasoning_text') {
      return false;
    }

    const existingText = item.text?.trim() ?? '';

    if (!existingText) {
      return false;
    }

    return existingText === normalizedReasoningText
      || existingText.includes(normalizedReasoningText)
      || normalizedReasoningText.includes(existingText);
  });
};

const withPreservedReasoning = (
  content: MessageContentItem[],
  reasoningText?: string,
): MessageContentItem[] => {
  if (!reasoningText?.trim() || isReasoningTextAlreadyRepresented(content, reasoningText)) {
    return content;
  }

  return [{ type: 'reasoning_text' as const, text: reasoningText }, ...content];
};

const getContentItemIdentity = (item: MessageContentItem) => {
  if (item.type === 'text') {
    return item.contentItemId
      ? `text:${item.contentItemId}`
      : undefined;
  }

  if (item.type === 'reasoning_text') {
    if (item.contentItemId) {
      return `reasoning_text:${item.contentItemId}`;
    }

    return `reasoning_text:${item.text?.trim() ?? ''}`;
  }

  if (item.type === 'intermediate_text') {
    return item.contentItemId
      ? `intermediate_text:${item.contentItemId}`
      : `intermediate_text:${normalizeIntermediateText(item.text)}`;
  }

  if (item.type === 'tool_invocation') {
    return item.toolInvocationId
      ? `tool_invocation:${item.toolInvocationId}`
      : item.contentItemId
        ? `tool_invocation_content:${item.contentItemId}`
        : undefined;
  }

  return undefined;
};

const isContentItemRepresented = (item: MessageContentItem, content: MessageContentItem[]) => {
  const identity = getContentItemIdentity(item);

  if (!identity) {
    return false;
  }

  return content.some((otherItem) => getContentItemIdentity(otherItem) === identity);
};

const isToolInvocationContentItem = (item: MessageContentItem): item is ToolInvocationContentItem => (
  typeof item === 'object'
  && item !== null
  && item.type === 'tool_invocation'
);

const isSameToolInvocation = (left: MessageContentItem, right: MessageContentItem) => {
  if (left.type !== 'tool_invocation' || right.type !== 'tool_invocation')
    return false;

  if (left.toolInvocationId?.trim() && right.toolInvocationId?.trim()) {
    return left.toolInvocationId === right.toolInvocationId;
  }

  return Boolean(left.contentItemId && right.contentItemId && left.contentItemId === right.contentItemId);
};

const isTerminalToolInvocation = (item: MessageContentItem) => (
  item.type === 'tool_invocation'
  && typeof item.status === 'string'
  && ['completed', 'failed', 'rejected', 'denied', 'cancelled'].includes(item.status)
);

const normalizeSupersededApprovalContent = (content: MessageContentItem[]) => {
  return content.reduce<MessageContentItem[]>((normalizedContent, item) => {
    const index = normalizedContent.findIndex(existing => isSameToolInvocation(existing, item));
    const existing = normalizedContent[index];

    if (existing?.type === 'tool_invocation' && item.type === 'tool_invocation') {
      normalizedContent[index] = mergeToolInvocation(existing, item);
    } else {
      normalizedContent.push(item);
    }

    return normalizedContent;
  }, []);
};

const settleSupersededApprovalContent = (
  messages: ChatMessage[],
  nextContent: MessageContentItem[],
  targetIndex = -1,
): { messages: ChatMessage[]; content: MessageContentItem[] } => {
  const normalizedNextContent = normalizeSupersededApprovalContent(nextContent);
  const incomingToolInvocations = normalizedNextContent
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.type === 'tool_invocation');

  if (incomingToolInvocations.length === 0) {
    return { messages, content: normalizedNextContent };
  }

  const settledIndexes = new Set<number>();
  const settledMessages = messages.map((message, messageIndex) => {
    if (message.role !== 'assistant' || messageIndex === targetIndex) {
      return message;
    }

    let changed = false;
    const settledContent = message.content.map((item) => {
      if (item.type !== 'tool_invocation') {
        return item;
      }

      const match = incomingToolInvocations.find(({ item: incomingItem, index }) => (
        !settledIndexes.has(index) && isSameToolInvocation(item, incomingItem)
      ));

      if (!match) {
        return item;
      }

      settledIndexes.add(match.index);
      changed = true;

      return mergeToolInvocation(item, match.item as ToolInvocationContentItem);
    });

    return changed ? { ...message, content: settledContent } : message;
  });

  const content = normalizedNextContent.filter((_, index) => !settledIndexes.has(index));

  return { messages: settledMessages, content };
};

const mergeContentItems = (existingContent: MessageContentItem[], nextContent: MessageContentItem[], reasoningText?: string): MessageContentItem[] => {
  const completedContent = withoutIntermediateTextRepresentedByFinalText(
    normalizeSupersededApprovalContent(withPreservedReasoning(nextContent.map(item => {
      const existing = existingContent.find(other => isSameToolInvocation(other, item));
      return existing?.type === 'tool_invocation' && item.type === 'tool_invocation'
        ? mergeToolInvocation(existing, item)
        : item;
    }), reasoningText)),
  );

  if (completedContent.some((item) => item.type === 'intermediate_text' || item.type === 'tool_invocation')) {
    return completedContent;
  }

  const existingPrefixContent = existingContent.filter((item) => (
    (item.type === 'reasoning_text' || item.type === 'intermediate_text' || item.type === 'tool_invocation')
    && !isContentItemRepresented(item, completedContent)
  ));

  return withoutIntermediateTextRepresentedByFinalText(
    normalizeSupersededApprovalContent(withPreservedReasoning([...existingPrefixContent, ...completedContent], reasoningText)),
  );
};

const getContentItemText = (item: MessageContentItem) => (
  'text' in item && typeof item.text === 'string' ? item.text.trim() : ''
);

const isTextItemRepresented = (item: MessageContentItem, content: MessageContentItem[]) => {
  const itemText = getContentItemText(item);

  if (!itemText) {
    return true;
  }

  const contentItemId = 'contentItemId' in item ? item.contentItemId : undefined;
  const candidates = content.filter((otherItem) => (
    otherItem.type === item.type
    && (!contentItemId || ('contentItemId' in otherItem && otherItem.contentItemId === contentItemId))
  ));

  return candidates.some((otherItem) => {
    const otherText = getContentItemText(otherItem);

    if (!otherText) {
      return false;
    }

    return otherText === itemText || otherText.includes(itemText) || itemText.includes(otherText);
  });
};

const isAssistantMessageRepresentedByContent = (localMessage: ChatMessage, candidateContent: MessageContentItem[]) => {
  const visibleLocalContent = localMessage.content.filter((item) => {
    if (item.type === 'text' || item.type === 'intermediate_text' || item.type === 'reasoning_text') {
      return Boolean(getContentItemText(item));
    }

    return item.type === 'tool_invocation';
  });

  if (visibleLocalContent.length === 0 && !localMessage.reasoningText?.trim()) {
    return false;
  }

  const contentRepresentsItems = visibleLocalContent.every((item) => {
    if (item.type === 'text' || item.type === 'intermediate_text' || item.type === 'reasoning_text') {
      return isTextItemRepresented(item, candidateContent);
    }

    return isContentItemRepresented(item, candidateContent);
  });

  return contentRepresentsItems
    && (!localMessage.reasoningText?.trim() || isReasoningTextAlreadyRepresented(candidateContent, localMessage.reasoningText));
};

const removeRepresentedStreamingAssistant = (
  messagesForConvo: ChatMessage[],
  completedMessage: ChatMessage,
  preservedIndex: number,
) => messagesForConvo.filter((message, index) => (
  index === preservedIndex
  || message.role !== 'assistant'
  || !message.isStreaming
  || Boolean(message.id && completedMessage.id && message.id !== completedMessage.id)
  || Boolean(message.runId && completedMessage.runId && message.runId !== completedMessage.runId)
  || !isAssistantMessageRepresentedByContent(message, completedMessage.content)
));

const upsertTextContentItem = (
  content: MessageContentItem[],
  contentType: 'text' | 'intermediate_text',
  text: string,
  contentItemId?: string,
  options?: { skipIfIntermediateTextAlreadyRepresented?: boolean },
): MessageContentItem[] => {
  const nextContent = contentType === 'intermediate_text'
    ? withoutEmptyTextPlaceholders(content)
    : [...content];

  if (contentType === 'intermediate_text'
    && !contentItemId
    && options?.skipIfIntermediateTextAlreadyRepresented
    && isIntermediateTextAlreadyRepresented(nextContent, text)) {
    return nextContent;
  }

  const itemIndex = nextContent.findIndex((item) => {
    if (contentItemId && (item.type === 'text' || item.type === 'intermediate_text')) {
      return item.contentItemId === contentItemId;
    }

    return item.type === contentType
      && !(item as { contentItemId?: string }).contentItemId;
  });

  if (itemIndex === -1) {
    const newItem: MessageContentItem = { type: contentType, ...(contentItemId ? { contentItemId } : {}), text };

    if (contentType === 'intermediate_text') {
      const firstFinalTextIndex = nextContent.findIndex((item) => item.type === 'text');
      const insertionIndex = firstFinalTextIndex === -1 ? nextContent.length : firstFinalTextIndex;

      nextContent.splice(insertionIndex, 0, newItem);

      return withoutIntermediateTextRepresentedByFinalText(nextContent);
    } else {
      nextContent.push(newItem);
    }

    return withoutIntermediateTextRepresentedByFinalText(nextContent);
  }

  nextContent[itemIndex] = contentType === 'intermediate_text'
    ? { type: 'intermediate_text', ...(contentItemId ? { contentItemId } : {}), text }
    : { type: 'text', ...(contentItemId ? { contentItemId } : {}), text };

  return withoutIntermediateTextRepresentedByFinalText(nextContent);
};

const isIntermediateTextAlreadyRepresented = (content: MessageContentItem[], text: string) => {
  const normalizedText = normalizeIntermediateText(text);

  if (!normalizedText) {
    return true;
  }

  const representedText = normalizeIntermediateText(content
    .filter((item): item is Extract<MessageContentItem, { type: 'intermediate_text' }> => item.type === 'intermediate_text')
    .map((item) => item.text)
    .join('\n\n'));

  return representedText === normalizedText || representedText.includes(normalizedText);
};

const upsertStreamingContentItem = (
  content: MessageContentItem[],
  contentItem: MessageContentItem,
): MessageContentItem[] => {
  const nextContent = contentItem.type === 'tool_invocation' || contentItem.type === 'reasoning_text'
    ? withoutEmptyTextPlaceholders(content)
    : [...content];

  if (contentItem.type === 'reasoning_text') {
    const reasoningText = contentItem.text ?? '';
    const contentItemId = contentItem.contentItemId;

    if (!contentItemId && isReasoningTextAlreadyRepresented(nextContent, reasoningText)) {
      return nextContent;
    }

    const itemIndex = contentItemId
      ? nextContent.findIndex((item) => item.type === 'reasoning_text' && item.contentItemId === contentItemId)
      : -1;

    if (itemIndex < 0) {
      return [...nextContent, { type: 'reasoning_text' as const, ...(contentItemId ? { contentItemId } : {}), text: reasoningText }];
    }

    return nextContent.map((item, index) => index === itemIndex
      ? { type: 'reasoning_text', contentItemId, text: reasoningText }
      : item);
  }

  const itemIndex = nextContent.findIndex((item) => {
    if (contentItem.type === 'tool_invocation') {
      return isSameToolInvocation(item, contentItem);
    }

    if (contentItem.type === 'intermediate_text' && contentItem.contentItemId) {
      return item.type === 'intermediate_text' && item.contentItemId === contentItem.contentItemId;
    }

    if (contentItem.type === 'text' && contentItem.contentItemId) {
      return item.type === 'text' && item.contentItemId === contentItem.contentItemId;
    }

    return item.type === contentItem.type;
  });

  if (itemIndex === -1) {
    nextContent.push(contentItem);
    return withoutIntermediateTextRepresentedByFinalText(nextContent);
  }

  const existingItem = nextContent[itemIndex];

  nextContent[itemIndex] = existingItem.type === 'tool_invocation' && contentItem.type === 'tool_invocation'
    ? mergeToolInvocation(existingItem, contentItem)
    : contentItem;

  return withoutIntermediateTextRepresentedByFinalText(nextContent);
};

const hasVisibleAssistantContent = (message: ChatMessage) => {
  const hasText = message.content.some((item) => (item.type === 'text' || item.type === 'intermediate_text') && Boolean(item.text?.trim()));
  const hasMedia = message.content.some((item) => !['text', 'intermediate_text'].includes(item.type));

  return hasText || hasMedia || Boolean(message.reasoningText?.trim());
};

const hasFinalAssistantText = (message: ChatMessage) => {
  return message.content.some((item) => item.type === 'text' && Boolean(item.text?.trim()));
};

const hasTerminalToolInvocationContent = (message: ChatMessage) => (
  message.content.some(isTerminalToolInvocation)
);

const hasOpenApprovalToolInvocationContent = (message: ChatMessage) => (
  message.content.some((item) => (
    isToolInvocationContentItem(item)
    && (
      item.status === 'requires_approval'
      || item.pendingApproval?.status === 'pending'
    )
  ))
);

const isDurableMessage = (message: ChatMessage) => (
  Boolean(message.id) || typeof message.sequence === 'number'
);

const canMergeLiveAssistantContinuation = (
  message: ChatMessage,
  metadata: RealtimeTimelineOptions,
) => {
  const messageMetadata = getMessageRealtimeMetadata(message);
  const canMergeOpenApprovalContinuation = hasOpenApprovalToolInvocationContent(message);

  if (
    message.role !== 'assistant'
    || !messageMetadata
    || messageMetadata.sessionId !== metadata.sessionId
    || messageMetadata.turnId !== metadata.turnId
    || (
      !canMergeOpenApprovalContinuation
      && (message.isStreaming !== true || isDurableMessage(message))
    )
  ) {
    return false;
  }

  return !(
    hasTerminalToolInvocationContent(message)
    && typeof metadata.previousItemId === 'string'
    && metadata.previousItemId !== messageMetadata.timelineItemId
  );
};

const findMergeableAssistantTextIndex = (
  messages: ChatMessage[],
  metadata: RealtimeTimelineOptions,
) => {
  if (!metadata.sessionId || !metadata.turnId) {
    return -1;
  }

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (canMergeLiveAssistantContinuation(messages[index], metadata)) {
      return index;
    }
  }

  return -1;
};

const findAssistantContentItemOwnerIndex = (
  messages: ChatMessage[],
  contentItem: MessageContentItem,
) => {
  const contentItemIdentity = getContentItemIdentity(contentItem);

  if (!contentItemIdentity) {
    return -1;
  }

  return messages.findIndex((message) => (
    message.role === 'assistant'
    && message.content.some((item) => getContentItemIdentity(item) === contentItemIdentity)
  ));
};

const findMergeableAssistantContentItemIndex = (
  messages: ChatMessage[],
  metadata: RealtimeTimelineOptions,
) => {
  if (!metadata.sessionId || !metadata.turnId) {
    return -1;
  }

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (canMergeLiveAssistantContinuation(messages[index], metadata)) {
      return index;
    }
  }

  return -1;
};

const isTransientIntermediateOnlyAssistantMessage = (
  message: ChatMessage,
  metadata: RealtimeTimelineOptions,
) => (
  message.role === 'assistant'
  && !isDurableMessage(message)
  && belongsToRealtimeInteraction(message, metadata)
  && message.content.length > 0
  && message.content.every((item) => item.type === 'intermediate_text' && Boolean(item.text?.trim()))
);

const mergeOrderedStreamingContentItems = (contentItems: MessageContentItem[]) => (
  contentItems.reduce<MessageContentItem[]>((mergedContent, contentItem) => (
    upsertStreamingContentItem(mergedContent, contentItem)
  ), [])
);

const compactPreviousIntermediateAssistantRows = (
  messages: ChatMessage[],
  targetIndex: number,
): ChatMessage[] => {
  const targetMessage = messages[targetIndex];
  const targetMetadata = targetMessage ? getMessageRealtimeMetadata(targetMessage) : undefined;

  if (!targetMessage || !targetMetadata?.sessionId || !targetMetadata.turnId) {
    return messages;
  }

  const foldedContent: MessageContentItem[] = [];
  let targetInsertionIndex = 0;
  const compactedMessages = messages.reduce<ChatMessage[]>((nextMessages, message, index) => {
    if (index === targetIndex) {
      targetInsertionIndex = nextMessages.length;
      return nextMessages;
    }

    if (index < targetIndex && isTransientIntermediateOnlyAssistantMessage(message, targetMetadata)) {
      foldedContent.push(...message.content);
      return nextMessages;
    }

    nextMessages.push(message);

    return nextMessages;
  }, []);

  const compactedTargetMessage: ChatMessage = foldedContent.length === 0
    ? targetMessage
    : {
        ...targetMessage,
        content: mergeOrderedStreamingContentItems([...foldedContent, ...targetMessage.content]),
      };

  compactedMessages.splice(targetInsertionIndex, 0, compactedTargetMessage);

  return compactedMessages;
};

export const MessagesProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [runFailures, setRunFailures] = useState<Map<string, RunFailureNotice[]>>(new Map());
  const [retryDraft, setRetryDraft] = useState<{ conversationId: string; text: string } | null>(null);
  const [messages, setMessages] = useState<Map<string, ChatMessage[]>>(new Map());

  const registerRealtimeMessageItem = (
    activeConversationId: string,
    role: 'user' | 'assistant',
    options: RealtimeTimelineOptions,
  ) => {
    const metadata = getRealtimeMetadata(options);

    if (!hasRealtimeMetadata(metadata)) {
      return;
    }

    setMessages(prevMessages => {
      const updatedMessages = new Map(prevMessages);
      const messagesForConvo = updatedMessages.get(activeConversationId) || [];
      const existingRealtimeMessageIndex = findRealtimeMessageIndex(messagesForConvo, metadata, role);

      if (existingRealtimeMessageIndex !== -1) {
        const nextMessages = [...messagesForConvo];

        nextMessages[existingRealtimeMessageIndex] = {
          ...nextMessages[existingRealtimeMessageIndex],
          ...toMessageRealtime(metadata),
        };
        if (metadata.sequence !== undefined && metadata.sequence !== messagesForConvo[existingRealtimeMessageIndex].sequence)
          placeSavedVoiceMessage(nextMessages, existingRealtimeMessageIndex);

        updatedMessages.set(activeConversationId, nextMessages);

        return updatedMessages;
      }

      const placeholderMessage: ChatMessage = {
        role,
        content: [{ type: 'text', ...(metadata.contentItemId ? { contentItemId: metadata.contentItemId } : {}), text: '' }],
        ...(role === 'assistant' ? { isStreaming: true } : {}),
        ...toMessageRealtime(metadata),
      };

      const nextMessages = insertRealtimeMessage(messagesForConvo, placeholderMessage, metadata);
      if (metadata.sequence !== undefined)
        placeSavedVoiceMessage(nextMessages, nextMessages.indexOf(placeholderMessage));

      updatedMessages.set(activeConversationId, nextMessages);

      return updatedMessages;
    });
  };

  const removeRealtimeMessageItem = (
    activeConversationId: string,
    options: RealtimeTimelineOptions,
  ) => {
    const metadata = getRealtimeMetadata(options);

    if (!hasRealtimeMetadata(metadata)) {
      return;
    }

    setMessages(prevMessages => {
      const updatedMessages = new Map(prevMessages);
      const messagesForConvo = updatedMessages.get(activeConversationId) || [];

      updatedMessages.set(activeConversationId, messagesForConvo.filter((message) => (
        getMessageRealtimeMetadata(message)?.timelineItemId !== metadata.timelineItemId
      )));

      return updatedMessages;
    });
  };

  const addUserMessage = (
    content: string,
    activeConversationId: string,
    images?: Image[],
    options?: { messageId?: string; contentItemId?: string; renderKey?: string } & RealtimeTimelineOptions,
  ) => {
    const trimmedContent = content.trim();

    if (!trimmedContent && !images?.length) {
      return;
    }

    const newContent: MessageContentItem[] = trimmedContent ? [{
      type: 'text',
      ...(options?.contentItemId ? { contentItemId: options.contentItemId } : {}),
      text: content
    }] : [];

    if (images) {
      newContent.push(...images.map((file): MessageContentItem => {
        const type = chatAttachmentKind(file.type);
        if (type !== 'image' && file.mediaId && file.urlExpiresAt) {
          return { type, url: file.data, mediaId: file.mediaId, urlExpiresAt: file.urlExpiresAt };
        }
        if (type !== 'image') return { type, url: file.data };

        const url = normalizeImageUrl(file.data, file.type);
        if (!file.mediaId) return { type, url };
        return {
          type, url, mediaId: file.mediaId,
          ...(file.urlExpiresAt ? { urlExpiresAt: file.urlExpiresAt } : {}),
          ...(file.editSelection ? { editSelection: file.editSelection } : {}),
        };
      }));
    }

    setMessages(prevMessages => {
      const updatedMessages = new Map(prevMessages);
      const messagesForConvo = updatedMessages.get(activeConversationId) || [];
      const metadata = getRealtimeMetadata(options);
      const existingRealtimeMessageIndex = findRealtimeMessageIndex(messagesForConvo, metadata, 'user');
      const streamingAssistantIndex = findLastStreamingAssistantIndex(messagesForConvo);
      const userMessage: ChatMessage = {
        ...(options?.messageId ? { id: options.messageId } : {}),
        ...(options?.renderKey ? { renderKey: options.renderKey } : {}),
        ...(typeof options?.sequence === 'number' ? { sequence: options.sequence } : {}),
        role: 'user',
        content: newContent,
        ...toMessageRealtime(metadata),
      };

      const existingIdentity = options?.messageId ? messagesForConvo.findIndex(message => message.id === options.messageId && message.role === 'user') : -1;

      if (existingIdentity !== -1 && existingRealtimeMessageIndex === -1) {
        const nextMessages = [...messagesForConvo];
        const previous = nextMessages[existingIdentity];

        nextMessages[existingIdentity] = { ...previous, ...userMessage,
          content: images ? newContent : upsertTextContentItem(previous.content, 'text', content, options?.contentItemId) };
        updatedMessages.set(activeConversationId, nextMessages);

        return updatedMessages;
      }

      if (existingRealtimeMessageIndex !== -1) {
        const nextMessages = [...messagesForConvo];

        nextMessages[existingRealtimeMessageIndex] = {
          ...nextMessages[existingRealtimeMessageIndex],
          ...toMessageRealtime(metadata),
          ...(options?.messageId ? { id: options.messageId } : {}),
          ...(typeof options?.sequence === 'number' ? { sequence: options.sequence } : {}),
          role: 'user',
          content: upsertTextContentItem(nextMessages[existingRealtimeMessageIndex].content, 'text', content, options?.contentItemId),
        };
        updatedMessages.set(activeConversationId, nextMessages);

        return updatedMessages;
      }

      if (hasRealtimeMetadata(metadata)) {
        updatedMessages.set(activeConversationId, insertRealtimeMessage(messagesForConvo, userMessage, metadata));

        return updatedMessages;
      }

      if (streamingAssistantIndex !== -1) {
        updatedMessages.set(activeConversationId, [
          ...messagesForConvo.slice(0, streamingAssistantIndex),
          userMessage,
          ...messagesForConvo.slice(streamingAssistantIndex),
        ]);
      } else {
        updatedMessages.set(activeConversationId, [
          ...messagesForConvo,
          userMessage,
        ]);
      }

      return updatedMessages;
    });
  };

  const reconcileUserMessageIdentity = (
    content: string,
    activeConversationId: string,
    messageId: string,
  ) => {
    const expectedText = content.trim();

    if (!expectedText || !messageId) {
      return;
    }

    setMessages(prevMessages => {
      const messagesForConvo = prevMessages.get(activeConversationId) || [];
      let optimisticMessageIndex = -1;

      for (let index = messagesForConvo.length - 1; index >= 0; index -= 1) {
        const message = messagesForConvo[index];
        const hasExpectedText = message.content.some((item) => (
          item.type === 'text' && item.text?.trim() === expectedText
        ));

        if (message.role === 'user' && !message.id && hasExpectedText) {
          optimisticMessageIndex = index;
          break;
        }
      }

      if (optimisticMessageIndex === -1) {
        return prevMessages;
      }

      const persistedMessageAlreadyExists = messagesForConvo.some((message) => message.id === messageId);
      const reconciledMessages = persistedMessageAlreadyExists
        ? messagesForConvo.filter((_, index) => index !== optimisticMessageIndex)
        : messagesForConvo.map((message, index) => (
          index === optimisticMessageIndex ? { ...message, id: messageId } : message
        ));
      const updatedMessages = new Map(prevMessages);

      updatedMessages.set(activeConversationId, reconciledMessages);

      return updatedMessages;
    });
  };

  const addAssistantMessage = (
    botResponse: ChatMessage['content'],
    activeConversationId: string
  ) => {
    logger.log(`Adding assistant message with conversation id: ${activeConversationId}`);

    // Add single message or if array of messages, add each message since
    // assistants can return multiple
    setMessages(prevMessages => {
      const updatedMessages = new Map(prevMessages);
      const messagesForConvo = updatedMessages.get(activeConversationId) || [];
      const newBotMessages: ChatMessage[] = [{
        role: 'assistant',
        content: botResponse,
      }];

      updatedMessages.set(activeConversationId, [...messagesForConvo, ...newBotMessages]);

      return updatedMessages;
    });
  };

  const completeStreamingAssistantMessage = (
    botResponse: ChatMessage['content'],
    activeConversationId: string,
    options?: { messageId?: string; runId?: string; webSources?: ChatMessage['webSources']; conversationSources?: Exclude<ChatMessage['conversationSources'], undefined>; contentType?: 'text' | 'intermediate_text'; contentItemId?: string; isIncomplete?: boolean } & RealtimeTimelineOptions
  ) => {
    setMessages(prevMessages => {
      const updatedMessages = new Map(prevMessages);
      const existingMessagesForConvo = [...(updatedMessages.get(activeConversationId) || [])];
      const metadata = getRealtimeMetadata(options);
      const targetIndex = [
        options?.messageId ? existingMessagesForConvo.findIndex(msg => msg.role === 'assistant' && msg.id === options.messageId) : -1,
        findExactRealtimeMessageIndex(existingMessagesForConvo, metadata, 'assistant'),
        !hasRealtimeMetadata(metadata) ? findCompletionStreamingAssistantIndex(existingMessagesForConvo, options) : -1,
        findPromotableLocalAssistantIndex(existingMessagesForConvo, options),
      ].find(index => index !== -1) ?? -1;
      const settled = settleSupersededApprovalContent(existingMessagesForConvo, botResponse, targetIndex);
      const messagesForConvo = settled.messages;
      const settledBotResponse = botResponse.length === 0 && targetIndex !== -1 && (options?.conversationSources || options?.webSources || options?.voice)
        && (!options?.messageId || messagesForConvo[targetIndex].id === options.messageId)
        ? messagesForConvo[targetIndex].content
        : settled.content;

      if (settledBotResponse.length === 0 && !hasViewableWebSources(options)
        && !(targetIndex !== -1 && (options?.conversationSources || options?.webSources || options?.voice))) {
        updatedMessages.set(activeConversationId, messagesForConvo);

        return updatedMessages;
      }

      const streamingIdx = hasRealtimeMetadata(metadata) ? -1 : findCompletionStreamingAssistantIndex(messagesForConvo, options);
      const existingCompletedIdx = options?.messageId
        ? messagesForConvo.findIndex(msg => msg.role === 'assistant' && msg.id === options.messageId)
        : -1;
      const existingRealtimeMessageIndex = findExactRealtimeMessageIndex(messagesForConvo, metadata, 'assistant');
      const lastAssistantIdx = [...messagesForConvo]
        .reverse()
        .findIndex(msg => msg.role === 'assistant' && !msg.isStreaming);
      const normalizedLastAssistantIdx = lastAssistantIdx === -1
        ? -1
        : messagesForConvo.length - 1 - lastAssistantIdx;

      const completedMessage: ChatMessage = {
        ...(options?.messageId ? { id: options.messageId } : {}),
        ...(options?.runId ? { runId: options.runId } : {}),
        ...(options?.conversationSources ? { conversationSources: options.conversationSources } : {}),
        ...(options?.webSources ? { webSources: options.webSources } : {}),
        ...(options?.voice ? { voice: options.voice } : {}),
        ...(typeof options?.sequence === 'number' ? { sequence: options.sequence } : {}),
        role: 'assistant',
        content: settledBotResponse,
        isStreaming: false,
        isIncomplete: options?.isIncomplete,
        reasoningText: undefined,
        ...toMessageRealtime(hasRealtimeMetadata(metadata) ? metadata : undefined),
      };

      if (existingCompletedIdx !== -1) {
        messagesForConvo[existingCompletedIdx] = {
          ...messagesForConvo[existingCompletedIdx],
          ...completedMessage,
          ...reconcileSavedMessageMetadata(messagesForConvo[existingCompletedIdx], messagesForConvo[existingCompletedIdx].id, completedMessage, completedMessage.id),
          content: mergeContentItems(messagesForConvo[existingCompletedIdx].content, settledBotResponse, messagesForConvo[existingCompletedIdx].reasoningText),
        };

        const compactedMessages = compactPreviousIntermediateAssistantRows(messagesForConvo, existingCompletedIdx);
        const compactedExistingIndex = compactedMessages.indexOf(messagesForConvo[existingCompletedIdx]);
        const dedupedMessages = removeRepresentedStreamingAssistant(
          compactedMessages,
          messagesForConvo[existingCompletedIdx],
          compactedExistingIndex === -1 ? existingCompletedIdx : compactedExistingIndex,
        );

        updatedMessages.set(activeConversationId, dedupedMessages);

        return updatedMessages;
      }

      if (existingRealtimeMessageIndex !== -1) {
        messagesForConvo[existingRealtimeMessageIndex] = {
          ...messagesForConvo[existingRealtimeMessageIndex],
          ...completedMessage,
          ...reconcileSavedMessageMetadata(messagesForConvo[existingRealtimeMessageIndex], messagesForConvo[existingRealtimeMessageIndex].id, completedMessage, completedMessage.id),
          content: mergeContentItems(messagesForConvo[existingRealtimeMessageIndex].content, settledBotResponse, messagesForConvo[existingRealtimeMessageIndex].reasoningText),
        };

        const compactedMessages = compactPreviousIntermediateAssistantRows(messagesForConvo, existingRealtimeMessageIndex);
        const compactedExistingIndex = compactedMessages.indexOf(messagesForConvo[existingRealtimeMessageIndex]);
        const dedupedMessages = removeRepresentedStreamingAssistant(
          compactedMessages,
          messagesForConvo[existingRealtimeMessageIndex],
          compactedExistingIndex === -1 ? existingRealtimeMessageIndex : compactedExistingIndex,
        );

        updatedMessages.set(activeConversationId, dedupedMessages);

        return updatedMessages;
      }

      if (streamingIdx !== -1) {
        messagesForConvo[streamingIdx] = {
          ...messagesForConvo[streamingIdx],
          ...completedMessage,
          ...reconcileSavedMessageMetadata(messagesForConvo[streamingIdx], messagesForConvo[streamingIdx].id, completedMessage, completedMessage.id),
          content: mergeContentItems(messagesForConvo[streamingIdx].content, settledBotResponse, messagesForConvo[streamingIdx].reasoningText),
        };
        updatedMessages.set(activeConversationId, compactPreviousIntermediateAssistantRows(messagesForConvo, streamingIdx));

        return updatedMessages;
      }

      const promotableLocalAssistantIdx = findPromotableLocalAssistantIndex(messagesForConvo, options);

      if (promotableLocalAssistantIdx !== -1) {
        messagesForConvo[promotableLocalAssistantIdx] = {
          ...messagesForConvo[promotableLocalAssistantIdx],
          ...completedMessage,
          ...reconcileSavedMessageMetadata(messagesForConvo[promotableLocalAssistantIdx], messagesForConvo[promotableLocalAssistantIdx].id, completedMessage, completedMessage.id),
          content: mergeContentItems(
            messagesForConvo[promotableLocalAssistantIdx].content,
            settledBotResponse,
            messagesForConvo[promotableLocalAssistantIdx].reasoningText,
          ),
        };
        updatedMessages.set(activeConversationId, compactPreviousIntermediateAssistantRows(messagesForConvo, promotableLocalAssistantIdx));

        return updatedMessages;
      }

      if (normalizedLastAssistantIdx !== -1 && normalizedLastAssistantIdx === messagesForConvo.length - 1) {
        const lastAssistant = messagesForConvo[normalizedLastAssistantIdx];

        if (matchesCompletionIdentity(lastAssistant, options) && areContentItemsEqual(lastAssistant.content, settledBotResponse)) {
          messagesForConvo[normalizedLastAssistantIdx] = {
            ...lastAssistant,
            ...completedMessage,
            ...reconcileSavedMessageMetadata(lastAssistant, lastAssistant.id, completedMessage, completedMessage.id),
          };
          updatedMessages.set(activeConversationId, messagesForConvo);

          return updatedMessages;
        }
      }

      const insertedMessages = hasRealtimeMetadata(metadata)
        ? insertRealtimeMessage(messagesForConvo, completedMessage, metadata)
        : [
          ...messagesForConvo,
          completedMessage,
        ];
      const insertedIndex = insertedMessages.indexOf(completedMessage);
      const compactedInsertedMessages = insertedIndex === -1
        ? insertedMessages
        : compactPreviousIntermediateAssistantRows(insertedMessages, insertedIndex);
      const compactedInsertedIndex = compactedInsertedMessages.indexOf(completedMessage);
      const dedupedInsertedMessages = compactedInsertedIndex === -1
        ? compactedInsertedMessages
        : removeRepresentedStreamingAssistant(compactedInsertedMessages, completedMessage, compactedInsertedIndex);

      updatedMessages.set(activeConversationId, dedupedInsertedMessages);

      return updatedMessages;
    });
  };

  // const addAssistantReasoningMessage = (
  //   reasoningText: string,
  //   activeConversationId: string
  // ) => {
  //   logger.log(`Adding bot reasoning message: ${JSON.stringify(reasoningText)}`);
  //   logger.log(`Adding bot reasoning message with id: ${activeConversationId}`);

  //   setMessages(prevMessages => {
  //     const updatedMessages = new Map(prevMessages);
  //     const messagesForConvo = updatedMessages.get(activeConversationId) || [];
  //     // Find the last assistant message
  //     const lastAssistantIdx = [...messagesForConvo].reverse().findIndex(msg => msg.role === 'assistant');
  //     if (lastAssistantIdx !== -1) {
  //       // Calculate the actual index from the end
  //       const idx = messagesForConvo.length - 1 - lastAssistantIdx;
  //       messagesForConvo[idx] = {
  //         ...messagesForConvo[idx],
  //         reasoningText,
  //       };
  //       updatedMessages.set(activeConversationId, [...messagesForConvo]);
  //     } else {
  //       // If no assistant message exists, add a new one
  //       const newBotMessage: ChatMessage = { role: 'assistant', content: [{ type: 'reasoning_text', text: reasoningText }] };
  //       updatedMessages.set(activeConversationId, [...messagesForConvo, newBotMessage]);
  //     }
  //     return updatedMessages;
  //   });
  // };

  const addStreamingAssistantMessage = (activeConversationId: string, options?: { renderKey?: string; messageId?: string; voice?: Exclude<ChatMessage['voice'], undefined> }) => {
    setMessages(prevMessages => {
      const updatedMessages = new Map(prevMessages);
      const messagesForConvo = [...(updatedMessages.get(activeConversationId) || [])];

      if (options?.voice) {
        const existing = options.messageId ? messagesForConvo.findIndex(message => message.id === options.messageId) : -1;

        if (existing !== -1) messagesForConvo[existing] = { ...messagesForConvo[existing], voice: options.voice, isStreaming: true };
        else messagesForConvo.push({ id: options.messageId, voice: options.voice, role: 'assistant',
          content: [{ type: 'text', text: '' }], isStreaming: true });

        updatedMessages.set(activeConversationId, messagesForConvo);

        return updatedMessages;
      }

      if (findLastStreamingAssistantIndex(messagesForConvo) !== -1) {
        return updatedMessages;
      }

      const lastAssistantIndex = [...messagesForConvo]
        .reverse()
        .findIndex((message) => message.role === 'assistant');
      const normalizedLastAssistantIndex = lastAssistantIndex === -1
        ? -1
        : messagesForConvo.length - 1 - lastAssistantIndex;

      if (
        normalizedLastAssistantIndex !== -1
        && normalizedLastAssistantIndex === messagesForConvo.length - 1
        && !hasFinalAssistantText(messagesForConvo[normalizedLastAssistantIndex])
      ) {
        messagesForConvo[normalizedLastAssistantIndex] = {
          ...messagesForConvo[normalizedLastAssistantIndex],
          isStreaming: true,
        };
        updatedMessages.set(activeConversationId, messagesForConvo);

        return updatedMessages;
      }

      updatedMessages.set(activeConversationId, [
        ...messagesForConvo,
        {
          role: 'assistant',
          content: [{ type: 'text', text: '' }],
          ...(options?.renderKey ? { renderKey: options.renderKey } : {}),
          isStreaming: true
        },
      ]);

      return updatedMessages;
    });
  };

  const updateStreamingAssistantMessage = (activeConversationId: string, text: string, options?: { contentType?: 'text' | 'intermediate_text'; contentItemId?: string; skipIfIntermediateTextAlreadyRepresented?: boolean } & RealtimeTimelineOptions) => {
    setMessages(prevMessages => {
      const updatedMessages = new Map(prevMessages);
      const messagesForConvo = [...(updatedMessages.get(activeConversationId) || [])];
      const contentType = getContentType(options);
      const metadata = getRealtimeMetadata(options);
      const exactRealtimeIdx = findExactRealtimeMessageIndex(messagesForConvo, metadata, 'assistant');
      const mergeableRealtimeIdx = exactRealtimeIdx === -1 && hasRealtimeMetadata(metadata)
        ? findMergeableAssistantTextIndex(messagesForConvo, metadata)
        : -1;
      const realtimeIdx = exactRealtimeIdx !== -1 ? exactRealtimeIdx : mergeableRealtimeIdx;
      const idx = realtimeIdx !== -1
        ? realtimeIdx
        : hasRealtimeMetadata(metadata)
          ? -1
          : findLastStreamingAssistantIndex(messagesForConvo);

      if (idx !== -1) {
        messagesForConvo[idx] = {
          ...messagesForConvo[idx],
          ...toMessageRealtime(hasRealtimeMetadata(metadata) ? metadata : undefined),
          ...reconcileSavedMessageMetadata(messagesForConvo[idx], messagesForConvo[idx].id, metadata, metadata.messageId),
          content: upsertTextContentItem(messagesForConvo[idx].content, contentType, text, options?.contentItemId, {
            skipIfIntermediateTextAlreadyRepresented: options?.skipIfIntermediateTextAlreadyRepresented,
          }),
        };
        updatedMessages.set(activeConversationId, compactPreviousIntermediateAssistantRows(messagesForConvo, idx));

        return updatedMessages;
      }

      const streamingMessage: ChatMessage = {
        role: 'assistant',
        content: [{ type: contentType, ...(options?.contentItemId ? { contentItemId: options.contentItemId } : {}), text }],
        isStreaming: true,
        ...toMessageRealtime(hasRealtimeMetadata(metadata) ? metadata : undefined),
      };

      const insertedMessages = hasRealtimeMetadata(metadata)
        ? insertRealtimeMessage(messagesForConvo, streamingMessage, metadata)
        : [
          ...messagesForConvo,
          streamingMessage,
        ];
      const insertedIndex = insertedMessages.indexOf(streamingMessage);

      updatedMessages.set(activeConversationId, insertedIndex === -1
        ? insertedMessages
        : compactPreviousIntermediateAssistantRows(insertedMessages, insertedIndex));

      return updatedMessages;
    });
  };

  const updateStreamingAssistantContentItem = (activeConversationId: string, contentItem: MessageContentItem, options?: RealtimeTimelineOptions) => {
    setMessages(prevMessages => {
      const updatedMessages = new Map(prevMessages);
      const settled = settleSupersededApprovalContent(
        [...(updatedMessages.get(activeConversationId) || [])],
        [contentItem],
      );
      const messagesForConvo = settled.messages;
      const settledContentItem = settled.content[0];

      if (!settledContentItem) {
        updatedMessages.set(activeConversationId, messagesForConvo);

        return updatedMessages;
      }

      const metadata = getRealtimeMetadata(options);
      const exactRealtimeIdx = findExactRealtimeMessageIndex(messagesForConvo, metadata, 'assistant');
      const streamingIdx = hasRealtimeMetadata(metadata) ? -1 : findLastStreamingAssistantIndex(messagesForConvo);
      const contentOwnerIdx = exactRealtimeIdx === -1 && streamingIdx === -1 && hasRealtimeMetadata(metadata)
        ? findAssistantContentItemOwnerIndex(messagesForConvo, settledContentItem)
        : -1;
      const mergeableRealtimeIdx = exactRealtimeIdx === -1 && contentOwnerIdx === -1 && hasRealtimeMetadata(metadata)
        ? findMergeableAssistantContentItemIndex(messagesForConvo, metadata)
        : -1;
      const realtimeIdx = exactRealtimeIdx !== -1
        ? exactRealtimeIdx
        : streamingIdx !== -1
          ? streamingIdx
          : contentOwnerIdx !== -1
            ? contentOwnerIdx
            : mergeableRealtimeIdx;
      const idx = realtimeIdx !== -1
        ? realtimeIdx
        : hasRealtimeMetadata(metadata)
          ? -1
          : findLastStreamingAssistantIndex(messagesForConvo);

      if (idx !== -1) {
        messagesForConvo[idx] = {
          ...messagesForConvo[idx],
          ...toMessageRealtime(hasRealtimeMetadata(metadata) ? metadata : undefined),
          ...reconcileSavedMessageMetadata(messagesForConvo[idx], messagesForConvo[idx].id, metadata, metadata.messageId),
          // Saved Live captions contain one full text projection without a content-item ID.
          // A later caption revision replaces that projection after history reconciliation.
          content: metadata.voice?.kind === 'spoken' && settledContentItem.type === 'text'
            ? [...messagesForConvo[idx].content.filter(item => item.type !== 'text'), settledContentItem]
            : upsertStreamingContentItem(messagesForConvo[idx].content, settledContentItem),
          ...(settledContentItem.type === 'reasoning_text' ? { reasoningText: undefined } : {}),
        };
        updatedMessages.set(activeConversationId, compactPreviousIntermediateAssistantRows(messagesForConvo, idx));

        return updatedMessages;
      }

      const streamingMessage: ChatMessage = {
        role: 'assistant',
        content: [settledContentItem],
        isStreaming: true,
        ...(settledContentItem.type === 'reasoning_text' ? { reasoningText: undefined } : {}),
        ...toMessageRealtime(hasRealtimeMetadata(metadata) ? metadata : undefined),
      };

      const insertedMessages = hasRealtimeMetadata(metadata)
        ? insertRealtimeMessage(messagesForConvo, streamingMessage, metadata)
        : [
          ...messagesForConvo,
          streamingMessage,
        ];
      const insertedIndex = insertedMessages.indexOf(streamingMessage);

      updatedMessages.set(activeConversationId, insertedIndex === -1
        ? insertedMessages
        : compactPreviousIntermediateAssistantRows(insertedMessages, insertedIndex));

      return updatedMessages;
    });
  };

  const updateStreamingAssistantReasoning = (activeConversationId: string, reasoning: string) => {
    setMessages(prevMessages => {
      const updatedMessages = new Map(prevMessages);
      const messagesForConvo = [...(updatedMessages.get(activeConversationId) || [])];
      const idx = findLastStreamingAssistantIndex(messagesForConvo);

      if (idx !== -1) {
        const nextReasoning = isReasoningTextAlreadyRepresented(messagesForConvo[idx].content, reasoning)
          ? undefined
          : reasoning;

        messagesForConvo[idx] = {
          ...messagesForConvo[idx],
          reasoningText: nextReasoning,
        };
        updatedMessages.set(activeConversationId, messagesForConvo);
      }

      return updatedMessages;
    });
  };

  const removeStreamingFlagFromAssistantMessage = (activeConversationId: string) => {
    setMessages(prevMessages => {
      const updatedMessages = new Map(prevMessages);
      const messagesForConvo = [...(updatedMessages.get(activeConversationId) || [])];
      const idx = findLastStreamingAssistantIndex(messagesForConvo);

      if (idx !== -1) {
        if (!hasVisibleAssistantContent(messagesForConvo[idx])) {
          updatedMessages.set(activeConversationId, messagesForConvo.filter((_, messageIndex) => messageIndex !== idx));

          return updatedMessages;
        }

        messagesForConvo[idx] = {
          ...messagesForConvo[idx],
          isStreaming: false,
        };
        updatedMessages.set(activeConversationId, messagesForConvo);
      }

      return updatedMessages;
    });
  };

  const associateRunWithMessages = (
    activeConversationId: string,
    runId: string,
    triggerMessageId?: string | null,
  ) => {
    setMessages(previous => {
      const next = new Map(previous);
      const conversationMessages = [...(next.get(activeConversationId) ?? [])];
      const triggerIndex = triggerMessageId
        ? conversationMessages.findIndex(message => message.role === 'user' && message.id === triggerMessageId)
        : findLastMessageIndex(conversationMessages, message => message.role === 'user');
      const assistantIndex = findLastMessageIndex(
        conversationMessages,
        (message, index) => message.role === 'assistant' && (
          (triggerIndex !== -1 && index > triggerIndex)
          || Boolean(message.isStreaming)
          || Boolean(message.isIncomplete)
        ),
      );

      if (triggerIndex !== -1) {
        conversationMessages[triggerIndex] = { ...conversationMessages[triggerIndex], runId };
      }

      if (assistantIndex !== -1) {
        conversationMessages[assistantIndex] = { ...conversationMessages[assistantIndex], runId };
      }

      if (triggerIndex !== -1 || assistantIndex !== -1) {
        next.set(activeConversationId, conversationMessages);
      }

      return next;
    });
  };

  const markRunAssistantMessageIncomplete = (
    activeConversationId: string,
    runId: string,
    messageId?: string | null,
  ) => {
    setMessages(previous => {
      const next = new Map(previous);
      const conversationMessages = [...(next.get(activeConversationId) ?? [])];
      const messageIdIndex = messageId
        ? conversationMessages.findIndex(message => message.role === 'assistant' && message.id === messageId)
        : -1;
      const targetIndex = messageIdIndex !== -1
        ? messageIdIndex
        : findLastMessageIndex(
          conversationMessages,
          message => message.role === 'assistant' && message.runId === runId,
        );

      if (targetIndex === -1) return next;

      conversationMessages[targetIndex] = {
        ...conversationMessages[targetIndex],
        runId,
        isStreaming: false,
        isIncomplete: true,
      };
      next.set(activeConversationId, conversationMessages);

      return next;
    });
  };

  const discardStreamingAssistantMessage = (activeConversationId: string) => {
    setMessages(prevMessages => {
      const updatedMessages = new Map(prevMessages);
      const messagesForConvo = [...(updatedMessages.get(activeConversationId) || [])];
      const idx = findLastStreamingAssistantIndex(messagesForConvo);

      if (idx !== -1) {
        messagesForConvo.splice(idx, 1);
        updatedMessages.set(activeConversationId, messagesForConvo);
      }

      return updatedMessages;
    });
  };

  const addRunFailure = (activeConversationId: string, failure: RunFailureNotice) => {
    setRunFailures(previous => {
      const next = new Map(previous);
      const existing = next.get(activeConversationId) ?? [];

      next.set(activeConversationId, [
        ...existing.filter(item => item.runId !== failure.runId),
        failure,
      ]);

      return next;
    });
  };

  const clearRunFailure = (activeConversationId: string, runId: string) => {
    setRunFailures(previous => {
      const next = new Map(previous);
      const remaining = (next.get(activeConversationId) ?? []).filter(item => item.runId !== runId);

      if (remaining.length > 0) next.set(activeConversationId, remaining);
      else next.delete(activeConversationId);

      return next;
    });
  };

  const requestRunRetry = (activeConversationId: string, failure: RunFailureNotice) => {
    if (failure.retryDraft) {
      setRetryDraft({ conversationId: activeConversationId, text: failure.retryDraft });
    }

    clearRunFailure(activeConversationId, failure.runId);
  };

  const consumeRetryDraft = () => setRetryDraft(null);

  return (
    <MessagesContext.Provider value={{
      messages,
      runFailures,
      retryDraft,
      registerRealtimeMessageItem,
      removeRealtimeMessageItem,
      addUserMessage,
      reconcileUserMessageIdentity,
      associateRunWithMessages,
      addAssistantMessage,
      completeStreamingAssistantMessage,
      setMessages,
      addStreamingAssistantMessage,
      updateStreamingAssistantMessage,
      updateStreamingAssistantContentItem,
      removeStreamingFlagFromAssistantMessage,
      discardStreamingAssistantMessage,
      markRunAssistantMessageIncomplete,
      updateStreamingAssistantReasoning,
      addRunFailure,
      clearRunFailure,
      requestRunRetry,
      consumeRetryDraft,
    }}>
      {children}
    </MessagesContext.Provider>
  );
};
