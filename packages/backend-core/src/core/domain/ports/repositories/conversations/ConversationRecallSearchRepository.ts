import type { ContextScope } from '../../../models/projects/ContextScope.js';
import type {
  ConversationRecallActiveContext,
  RankedConversationRecallChunk,
} from "../../../models/conversation-recall/ConversationRecall.js";
import type { EmbeddingMetric } from "../../../models/embeddings/EmbeddingProfile.js";

export interface ConversationRecallCandidateSearchInput {
    /** Internal identity binding; absent for ordinary conversation recall. */
    readonly identityAssistantId?: string | null;
  readonly conversationAssistantId?: string | null;
  readonly contextScope?: ContextScope;
  readonly userId: string;
  readonly defaultEnabled: boolean;
  readonly limit: number;
  readonly conversationId?: string;
  readonly activeContext?: ConversationRecallActiveContext;
  readonly dateFrom?: Date;
  readonly dateTo?: Date;
}

export interface ConversationRecallSearchRepository {
  searchLexical(input: ConversationRecallCandidateSearchInput & { query: string }): Promise<readonly RankedConversationRecallChunk[]>;
  searchSemantic(input: ConversationRecallCandidateSearchInput & {
    generationId?: string;
    embeddingSpaceKey?: string;
    metric?: EmbeddingMetric;
    embeddingKey?: string;
    embedding: readonly number[];
    dimension: number;
    minSimilarity: number;
  }): Promise<readonly RankedConversationRecallChunk[]>;
}
