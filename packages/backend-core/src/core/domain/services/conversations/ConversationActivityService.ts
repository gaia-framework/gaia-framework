import { Conversation, ConversationActivityType } from "../../models/conversation/Conversation.js";
import { Message } from "../../models/messages/Message.js";

export interface ConversationActivityService {
  recordMessageActivity(
    message: Message,
    activityType?: ConversationActivityType,
    options?: {
      userId?: string;
      conversation?: Conversation;
      lastReadMessageSequence?: number | null;
    },
  ): Promise<void>;
}