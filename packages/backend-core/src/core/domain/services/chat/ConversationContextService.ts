import { Message } from "../../models/messages/Message.js";

// Realtime call startup has an independent item budget. Task Runs read canonical history.
export const LIVE_HISTORY_ITEMS = 128;

export interface ConversationContextService {
  getRecentMessages(
    userId: string,
    conversationId: string,
    voiceTrigger?: Message,
    includeEarlierRecordings?: boolean,
  ): Promise<Message[]>;
  invalidate(userId: string, conversationId: string): Promise<void>;
}
