import type {
  ConversationRecallCanonicalConversation,
  ConversationRecallChunk,
  ConversationRecallChunkDraft,
  ConversationRecallEmbeddingLease,
  ConversationRecallIndexLease,
  ConversationRecallProjectionStats,
} from "../../../models/conversation-recall/ConversationRecall.js";

export interface ConversationRecallIndexRepository {
  markBackfillBatch(input: { defaultEnabled: boolean; afterConversationId?: string; limit: number }): Promise<{ marked: number; lastConversationId?: string }>;
  reconcileEligibleConversations(defaultEnabled: boolean, limit: number): Promise<number>;
  claimDirtyConversations(input: {
    defaultEnabled: boolean;
    limit: number;
    leaseDurationMs: number;
    now: Date;
    chunkerVersion: number;
    projectionSchemaVersion: number;
    extractionPolicyVersion: number;
  }): Promise<ConversationRecallIndexLease[]>;
  renewConversationLease(input: {
    lease: ConversationRecallIndexLease;
    now: Date;
    leaseExpiresAt: Date;
  }): Promise<boolean>;
  getCanonicalConversation(conversationId: string): Promise<ConversationRecallCanonicalConversation | null>;
  getActiveChunks(conversationId: string): Promise<readonly ConversationRecallChunk[]>;
  openRebuild?(lease: ConversationRecallIndexLease): Promise<{
    conversation: ConversationRecallCanonicalConversation["conversation"];
    pages: AsyncIterable<ConversationRecallCanonicalConversation["messages"]>;
    prefixLength: number;
  } | null>;
  publishLexicalRevision(input: {
    lease: ConversationRecallIndexLease;
    chunks: readonly ConversationRecallChunkDraft[];
    reusedChunkIds: readonly string[];
    rebuild?: {
      prefixLength: number;
      chunks: AsyncIterable<readonly ConversationRecallChunkDraft[]>;
      signal: AbortSignal;
    };
    publishedAt: Date;
    generationId?: string;
    embeddingKey?: string;
    embeddingSpaceKey?: string;
    embeddingModel?: string;
  }): Promise<boolean>;
  failConversation(input: {
    lease: ConversationRecallIndexLease;
    errorCode: string;
    nextAttemptAt: Date;
    failed: boolean;
  }): Promise<boolean>;
  reconcileEmbeddingProjections(input: {
    defaultEnabled: boolean;
    generationId?: string;
    embeddingSpaceKey?: string;
    embeddingKey?: string;
    model: string;
    limit: number;
    now: Date;
  }): Promise<number>;
  claimPendingEmbeddings(input: {
    defaultEnabled: boolean;
    generationId?: string;
    embeddingKey?: string;
    model: string;
    limit: number;
    leaseDurationMs: number;
    now: Date;
  }): Promise<readonly ConversationRecallEmbeddingLease[]>;
  canProcessEmbedding(lease: ConversationRecallEmbeddingLease, defaultEnabled: boolean): Promise<boolean>;
  renewEmbeddingLease(input: {
    lease: ConversationRecallEmbeddingLease;
    now: Date;
    leaseExpiresAt: Date;
  }): Promise<boolean>;
  completeEmbedding(input: {
    lease: ConversationRecallEmbeddingLease;
    vector: readonly number[];
    dimension: number;
    indexedAt: Date;
  }): Promise<boolean>;
  failEmbedding(input: {
    lease: ConversationRecallEmbeddingLease;
    errorCode: string;
    nextAttemptAt: Date;
    failed: boolean;
  }): Promise<boolean>;
  publishReadySemanticRevisions(generationId: string, limit: number): Promise<number>;
  getStats(generationId?: string): Promise<ConversationRecallProjectionStats>;
  validateSelfRetrieval(generationId: string): Promise<boolean>;
  deleteUnneededProjections(defaultEnabled: boolean, limit: number): Promise<number>;
}
