import type { ContextScope } from '../../../models/projects/ContextScope.js';
import type {
  ConversationRecallHistoryPage,
  ConversationRecallRecentConversation,
  ConversationRecallResult,
} from "../../../models/conversation-recall/ConversationRecall.js";
import type {
  ConversationRecapCitation,
  ConversationRecapSourceConversation,
  ConversationRecapSourcePage,
} from "../../../models/conversation-recall/ConversationRecap.js";

export interface ConversationRecallCanonicalRepository {
  hydrateCandidate(input: {
    /** Internal identity binding; absent for ordinary conversation recall. */
    readonly identityAssistantId?: string | null;
    contextScope?: ContextScope;
    userId: string;
    defaultEnabled: boolean;
    conversationId: string;
    chunkId: string;
    startSequence: number;
    endSequence: number;
    maximumTokens: number;
  }): Promise<ConversationRecallResult | null>;
  getRecentConversations(input: {
    contextScope?: ContextScope;
    userId: string;
    defaultEnabled: boolean;
    limit: number;
    cursor?: string;
    dateFrom?: Date;
    dateTo?: Date;
  }): Promise<{ conversations: readonly ConversationRecallRecentConversation[]; nextCursor?: string }>;
  getConversationHistory(input: {
    contextScope?: ContextScope;
    userId: string;
    defaultEnabled: boolean;
    conversationId: string;
    beforeSequence?: number;
    cursor?: string;
    maxMessages: number;
    maximumTokens: number;
  }): Promise<ConversationRecallHistoryPage | null>;
  getRecapSourcePage(input: {
    contextScope?: ContextScope;
    userId: string;
    defaultEnabled: boolean;
    conversationId: string;
    afterSequence?: number;
    limit: number;
    dateFrom?: Date;
    dateTo?: Date;
  }): Promise<ConversationRecapSourcePage | null>;
  revalidateRecapSources(input: {
    contextScope?: ContextScope;
    userId: string;
    defaultEnabled: boolean;
    conversations: readonly ConversationRecapSourceConversation[];
    citations: readonly ConversationRecapCitation[];
    dateFrom?: Date;
    dateTo?: Date;
  }): Promise<readonly ConversationRecapSourceConversation[] | null>;
}
