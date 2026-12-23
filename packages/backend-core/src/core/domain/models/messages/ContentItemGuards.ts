import { ContentItem, TextContentItem, IntermediateTextContentItem, ImageContentItem, LLMInputContentItem, MessageContentInput, ResolvedImageContentItem, ToolInvocationContentItem } from "./Message.js";
import { mergeToolInvocationContent } from '../tools/ToolInvocationStatusPolicy.js';
import type { Message } from "./Message.js";

export type AssistantDisplayContentItem =
  | (TextContentItem & { type: 'reasoning_text' })
  | IntermediateTextContentItem
  | ToolInvocationContentItem;

export function isTextContentItem(item: MessageContentInput): item is TextContentItem | IntermediateTextContentItem {
  return item.type === 'text' || item.type === 'reasoning_text' || item.type === 'intermediate_text';
}

export function isProviderInputTextContentItem(item: MessageContentInput): item is TextContentItem {
  return item.type === 'text' || item.type === 'reasoning_text';
}

export function isToolInvocationContentItem(item: ContentItem): item is ToolInvocationContentItem {
  return item.type === 'tool_invocation';
}

export function isAssistantDisplayContentItem(item: MessageContentInput): item is AssistantDisplayContentItem {
  return item.type === 'reasoning_text' || item.type === 'intermediate_text' || item.type === 'tool_invocation';
}

export function isSameAssistantDisplayContentItem(left: MessageContentInput, right: MessageContentInput): boolean {
  if (left.type !== right.type) {
    return false;
  }

  if (left.type === 'tool_invocation' && right.type === 'tool_invocation') {
    return left.toolInvocationId === right.toolInvocationId;
  }

  if (left.type === 'intermediate_text' && right.type === 'intermediate_text') {
    if (left.contentItemId || right.contentItemId) {
      return left.contentItemId === right.contentItemId;
    }

    return left.text === right.text;
  }

  if (left.type === 'reasoning_text' && right.type === 'reasoning_text') {
    if (left.contentItemId || right.contentItemId) {
      return left.contentItemId === right.contentItemId;
    }

    return left.text === right.text;
  }

  return false;
}

export function upsertAssistantDisplayContentItems(existing: ContentItem[], updates: ContentItem[]): void {
  for (const update of updates) {
    if (!isAssistantDisplayContentItem(update)) {
      continue;
    }

    const index = existing.findIndex((item) => isSameAssistantDisplayContentItem(item, update));
    if (index < 0) {
      existing.push(update);
    } else {
      existing[index] = update;
    }
  }
}

export function mergeAssistantDisplayContentPrefix(
  messageContent: MessageContentInput[],
  contentPrefix: MessageContentInput[],
): MessageContentInput[] {
  const displayPrefix = contentPrefix.filter(isAssistantDisplayContentItem);
  if (displayPrefix.length === 0) {
    return messageContent;
  }

  const mergedPrefix = [...displayPrefix];
  const missingMessageDisplayItems: MessageContentInput[] = [];

  for (const messageItem of messageContent) {
    if (!isAssistantDisplayContentItem(messageItem)) {
      continue;
    }

    const index = mergedPrefix.findIndex((item) => isSameAssistantDisplayContentItem(item, messageItem));
    if (index < 0) {
      missingMessageDisplayItems.push(messageItem);
      continue;
    }

    mergedPrefix[index] = mergeAssistantDisplayContentItem(mergedPrefix[index], messageItem);
  }

  const nonDisplayContent = messageContent.filter((item) => !isAssistantDisplayContentItem(item));
  const firstFinalTextIndex = nonDisplayContent.findIndex((item) => item.type === 'text');
  const insertionIndex = firstFinalTextIndex < 0 ? nonDisplayContent.length : firstFinalTextIndex;
  return [
    ...nonDisplayContent.slice(0, insertionIndex),
    ...mergedPrefix,
    ...missingMessageDisplayItems,
    ...nonDisplayContent.slice(insertionIndex),
  ];
}

export function withGaiaTextContentItemIds<TContent extends MessageContentInput>(
  message: Message<TContent>,
): Message<TContent> {
  let highestGaiaTextContentItemIndex = getHighestGaiaTextContentItemIndex(message.content);
  let textContentItemIndex = 0;

  return {
    ...message,
    content: message.content.map((item) => {
      if (item.type !== 'text') {
        return item;
      }

      textContentItemIndex += 1;

      if (item.contentItemId) {
        return item;
      }

      highestGaiaTextContentItemIndex = Math.max(
        highestGaiaTextContentItemIndex + 1,
        textContentItemIndex,
      );

      return {
        ...item,
        contentItemId: `gaia_text_${highestGaiaTextContentItemIndex}`,
      };
    }),
  };
}

function hasContentId(item: unknown): item is { contentItemId: string } {
  return !!item && typeof item === 'object' && 'contentItemId' in item
    && typeof item.contentItemId === 'string' && item.contentItemId.length > 0;
}

function isIdentifiedReasoning(item: unknown): item is TextContentItem & { contentItemId: string } {
  return hasContentId(item) && 'type' in item && item.type === 'reasoning_text'
    && 'text' in item && typeof item.text === 'string';
}

/**
 * Older wait checkpoints copied the whole prefix and could restart ID allocation.
 * Keep the first occurrence of each (ID, text) pair, preserving distinct summaries
 * even if one of the two fields matches. Never change the stored record.
 */
export function restoreReasoningIdentities<T>(content: readonly T[]): T[] {
  const seen = new Map<string, Set<string>>();
  const result: T[] = [];
  let reserved: Set<string> | undefined;
  let recovered = 0;
  for (const item of content) {
    if (!isIdentifiedReasoning(item)) {
      result.push(item);
      continue;
    }

    const summaries = seen.get(item.contentItemId);
    if (!summaries) {
      seen.set(item.contentItemId, new Set([item.text]));
      result.push(item);
    } else if (!summaries.has(item.text)) {
      summaries.add(item.text);
      reserved ??= new Set(content.flatMap(value => hasContentId(value) ? [value.contentItemId] : []));
      let id: string;
      do { id = `gaia_recovered_reasoning_${++recovered}`; } while (reserved.has(id));
      result.push({ ...item, contentItemId: id });
    }
  }
  return result;
}

// Some model turns have no summary. Their reserved IDs leave gaps after a resume.
export function getNextGaiaReasoningIndex(content: readonly MessageContentInput[]): number {
  let highest = 0;
  let count = 0;
  for (const item of content) {
    if (item.type !== 'reasoning_text') continue;
    count++;
    const suffix = /^gaia_reasoning_(\d+)$/.exec(item.contentItemId ?? '')?.[1];
    if (suffix && Number.isSafeInteger(Number(suffix))) highest = Math.max(highest, Number(suffix));
  }
  return Math.max(highest, count) + 1;
}

export function getNextGaiaTextContentItemId(
  content: readonly MessageContentInput[],
): string {
  const nextIndex = Math.max(
    getHighestGaiaTextContentItemIndex(content) + 1,
    content.filter((item) => item.type === 'text').length + 1,
  );
  return `gaia_text_${nextIndex}`;
}

function getHighestGaiaTextContentItemIndex(
  content: readonly MessageContentInput[],
): number {
  return content.reduce((highestIndex, item) => {
    const match = /^gaia_text_(\d+)$/.exec(item.contentItemId ?? '');
    if (!match) {
      return highestIndex;
    }

    return Math.max(highestIndex, Number.parseInt(match[1], 10));
  }, 0);
}

function mergeAssistantDisplayContentItem(existing: AssistantDisplayContentItem, update: AssistantDisplayContentItem): AssistantDisplayContentItem {
  if (existing.type === 'tool_invocation' && update.type === 'tool_invocation') {
    return mergeToolInvocationContent(existing, update);
  }

  return update;
}

export function isImageContentItem(item: ContentItem): item is ImageContentItem {
  return item.type === 'image';
}

export function isResolvedImageContentItem(item: LLMInputContentItem): item is ResolvedImageContentItem {
  return item.type === 'image' && typeof item.url === 'string';
}
