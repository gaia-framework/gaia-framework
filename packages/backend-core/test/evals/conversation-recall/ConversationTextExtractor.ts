import type { ContentItem } from "../../../src/core/domain/models/messages/Message.js";
import {
  extractConversationRecallMessages,
  extractConversationRecallText,
  hashConversationRecallText,
} from "../../../src/core/domain/services/conversation-recall/ConversationRecallPolicy.js";
import type {
  ConversationRecallFixture,
  ExtractedConversationMessage,
} from "./ConversationRecallEvalTypes.js";

export function extractSearchableConversationMessages(
  fixture: ConversationRecallFixture,
): readonly ExtractedConversationMessage[] {
  if (fixture.deleted) {
    return [];
  }

  return extractConversationRecallMessages({ conversation: fixture.conversation, messages: fixture.messages });
}

export function extractFinalText(content: readonly ContentItem[]): string {
  return extractConversationRecallText(content);
}

export function renderRoleLabeledMessage(message: ExtractedConversationMessage): string {
  return `${message.role === "user" ? "User" : "Assistant"}: ${message.text}`;
}

export function hashConversationText(text: string): string {
  return hashConversationRecallText(text);
}
