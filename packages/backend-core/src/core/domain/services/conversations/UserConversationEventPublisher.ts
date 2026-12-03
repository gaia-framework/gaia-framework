import {
  UserConversationEventOrigin,
  UserConversationEventReason,
  UserConversationSummaryProjection,
} from "../../models/events/UserEvent.js";
import type { Conversation } from "../../models/conversation/Conversation.js";

export interface PublishUserConversationEventOptions {
  awaitDelivery?: boolean;
  summaryContext?: {
    conversation: Conversation;
    userId: string;
    latestMessageSequence: number | null;
    lastReadMessageSequence: number | null;
  };
}

export interface UserConversationEventPublisher {
  publishConversationUpdated(
    conversationId: string,
    reason: Exclude<UserConversationEventReason, "deleted">,
    userId?: string,
    origin?: UserConversationEventOrigin,
    summary?: UserConversationSummaryProjection,
    options?: PublishUserConversationEventOptions,
  ): Promise<void>;
  publishConversationDeleted(conversationId: string, userId: string): Promise<void>;
}