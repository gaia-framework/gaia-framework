import { acceptsToolInvocationStatus } from '../tools/ToolInvocationStatusPolicy.js';
import { AssistantDisplayContentItem, isAssistantDisplayContentItem, isSameAssistantDisplayContentItem, mergeAssistantDisplayContentPrefix, withGaiaTextContentItemIds } from "./ContentItemGuards.js";
import { ContentItem, IntermediateTextContentItem, Message, MessageContentInput, ToolInvocationContentItem } from "./Message.js";
import { LLMExecutionEvent } from "./MessageEvent.js";

export class AssistantResponseEventBuilder {
  private readonly contentPrefix: ContentItem[];
  private nextReasoningContentItemIndex = 0;

  constructor(initialPrefix: ContentItem[] = []) {
    this.contentPrefix = initialPrefix.filter(isAssistantDisplayContentItem);
    this.nextReasoningContentItemIndex = this.contentPrefix.filter((item) => item.type === "reasoning_text").length;
  }

  appendReasoningText(text: string, contentItemId?: string): LLMExecutionEvent | null {
    const trimmedText = text.trim();
    if (!trimmedText) {
      return null;
    }

    const item: AssistantDisplayContentItem = {
      type: "reasoning_text",
      contentItemId: contentItemId ?? this.createReasoningContentItemId(),
      text: trimmedText,
    };

    if (!this.upsertDisplayContentItem(item)) {
      return null;
    }

    return {
      event: "message.reasoning_text.done",
      type: "message.reasoning_text.done",
      contentItemId: item.contentItemId,
      text: trimmedText,
    };
  }

  appendIntermediateText(item: IntermediateTextContentItem): LLMExecutionEvent | null {
    if (!this.upsertDisplayContentItem(item)) {
      return null;
    }

    return {
      event: "message.intermediate.completed",
      type: "message.intermediate.completed",
      message: {
        role: "assistant",
        content: [item],
      },
    };
  }

  upsertToolInvocation(toolInvocation: ToolInvocationContentItem): LLMExecutionEvent | null {
    if (!this.upsertDisplayContentItem(toolInvocation)) {
      return null;
    }

    return {
      event: "message.tool_invocation.updated",
      type: "message.tool_invocation.updated",
      toolInvocation,
    };
  }

  completeMessage(message: Message<MessageContentInput>): LLMExecutionEvent {
    return {
      event: "message.completed",
      type: "message.completed",
      message: this.mergeIntoMessage(message),
    };
  }

  getContentPrefix(): ContentItem[] {
    return [...this.contentPrefix];
  }

  mergeIntoMessage(message: Message<MessageContentInput>): Message<MessageContentInput> {
    return withGaiaTextContentItemIds({
      ...message,
      content: mergeAssistantDisplayContentPrefix(message.content, this.contentPrefix),
    });
  }

  private upsertDisplayContentItem(update: AssistantDisplayContentItem): boolean {
    const index = this.contentPrefix.findIndex((item) => isSameAssistantDisplayContentItem(item, update));
    if (index < 0) {
      this.contentPrefix.push(update);
      return true;
    }

    const existing = this.contentPrefix[index];
    if (existing.type === "tool_invocation" && update.type === "tool_invocation") {
      if (!acceptsToolInvocationStatus(existing.status, update.status)) {
        return false;
      }
    }

    if (JSON.stringify(existing) === JSON.stringify(update)) {
      return false;
    }

    this.contentPrefix[index] = update;
    return true;
  }

  private createReasoningContentItemId(): string {
    this.nextReasoningContentItemIndex += 1;
    return `gaia_reasoning_${this.nextReasoningContentItemIndex}`;
  }
}
