import { Message } from "../../models/messages/Message.js";

export interface ConversationContextService {
  getRecentMessages(
    userId: string,
    conversationId: string,
    voiceTrigger?: Message,
    includeEarlierRecordings?: boolean,
  ): Promise<Message[]>;
  invalidate(userId: string, conversationId: string): Promise<void>;
}
