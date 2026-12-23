import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import type { ConversationRecallHistoryPage, ConversationRecallRecentConversation } from "../../../domain/models/conversation-recall/ConversationRecall.js";

export interface ConversationHistoryQueryAppService {
  getRecent(input: {
    continuationFrom?: string;
    continuationRun?: string;
    contextScope?: ContextScope;
    userId: string;
    limit?: number;
    cursor?: string;
    dateFrom?: Date;
    dateTo?: Date;
  }): Promise<{ recallDisabled?: boolean; conversations: readonly ConversationRecallRecentConversation[]; nextCursor?: string }>;
  getHistory(input: { contextScope?: ContextScope; userId: string; conversationId: string; beforeSequence?: number; cursor?: string; maxMessages?: number }): Promise<ConversationRecallHistoryPage | null>;
}
