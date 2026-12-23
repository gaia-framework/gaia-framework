import type { ContextScope } from '../projects/ContextScope.js';
import type { MessageRole } from "../messages/Message.js";
import type { Conversation } from "../conversation/Conversation.js";
import type { Message } from "../messages/Message.js";

export type ConversationRecallSemanticMode = "disabled" | "auto" | "required";
export type ConversationRecallSearchMode = "lexical" | "semantic" | "hybrid";

export class ConversationRecallValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConversationRecallValidationError";
  }
}

export interface ConversationRecallPreference {
  readonly userId: string;
  readonly enabled: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ConversationRecallSourceMessage {
  readonly id: string;
  readonly conversationId: string;
  readonly sequence: number;
  readonly role: Extract<MessageRole, "user" | "assistant">;
  readonly text: string;
  readonly timestamp: Date;
  readonly contentHash: string;
}

/** UTF-16 offsets into the normalized text extracted from one canonical message. */
export interface ConversationRecallSourceSpan {
  readonly messageId: string;
  readonly conversationId: string;
  readonly sequence: number;
  readonly role: Extract<MessageRole, "user" | "assistant">;
  readonly text: string;
  readonly timestamp: Date;
  readonly contentHash: string;
  readonly startOffset: number;
  readonly endOffset: number;
}

export interface ConversationRecallTurn {
  readonly conversationId: string;
  readonly messages: readonly ConversationRecallSourceMessage[];
  readonly startSequence: number;
  readonly endSequence: number;
  readonly timestamp: Date;
}

export interface ConversationRecallChunkDraft {
  readonly id: string;
  readonly conversationId: string;
  readonly title: string;
  readonly body: string;
  readonly embeddingText: string;
  readonly startSequence: number;
  readonly endSequence: number;
  readonly timestamp: Date;
  readonly tokenCount: number;
  readonly contentHash: string;
  readonly sources: readonly ConversationRecallSourceSpan[];
}

export interface ConversationRecallChunk extends ConversationRecallChunkDraft {
  readonly chunkerVersion: number;
  readonly projectionSchemaVersion: number;
  readonly extractionPolicyVersion: number;
  readonly createdAt: Date;
}

export interface RankedConversationRecallChunk {
  readonly chunk: ConversationRecallChunk;
  readonly rank: number;
  readonly score: number;
  readonly source: ConversationRecallSearchMode;
}

export interface ConversationRecallActiveContext {
  readonly conversationId: string;
  /** Undefined means coverage is unknown. An empty array means known-empty coverage. */
  readonly workingContextMessageIds?: readonly string[];
}

export interface ConversationRecallDateRange {
  readonly dateFrom?: Date;
  readonly dateTo?: Date;
}

export interface ConversationRecallSearchInput {
  /** Internal callers can forbid sending a query to an embedding provider. */
  readonly lexicalOnly?: boolean;
  /** An explicit exact ID required by the search tool, never an authorization condition. */
  readonly lexicalIdentifier?: string;
  /** Internal identity binding; absent for ordinary conversation recall. */
  readonly identityAssistantId?: string | null;
  /** Constrain ordinary recall to one assistant. Null selects built-in GAIA. */
  readonly conversationAssistantId?: string | null;
  readonly contextScope?: ContextScope;
  readonly userId: string;
  readonly query: string;
  readonly conversationId?: string;
  readonly activeContext?: ConversationRecallActiveContext;
  readonly dateFrom?: Date;
  readonly dateTo?: Date;
  readonly maxResults?: number;
}

export interface ConversationRecallEvidenceMessage {
  readonly messageId: string;
  readonly sequence: number;
  readonly role: Extract<MessageRole, "user" | "assistant">;
  readonly text: string;
  readonly createdAt: Date;
  readonly excerpted?: boolean;
  /** Internal canonical-source coordinates. Tool adapters intentionally omit these. */
  readonly sourceStartOffset?: number;
  readonly sourceEndOffset?: number;
}

export interface ConversationRecallResult {
  readonly conversationId: string;
  readonly title: string;
  readonly startSequence: number;
  readonly endSequence: number;
  readonly startedAt: Date;
  readonly endedAt: Date;
  readonly messages: readonly ConversationRecallEvidenceMessage[];
  readonly tokenCount: number;
}

export interface ConversationRecallSearchOutput {
  readonly results: readonly ConversationRecallResult[];
  readonly resultCount: number;
  readonly mode: ConversationRecallSearchMode;
}

export interface ConversationRecallIndexState {
  readonly conversationId: string;
  readonly desiredRevision: number;
  readonly activeLexicalRevision?: number;
  readonly activeSemanticRevision?: number;
  readonly activeSemanticGenerationId?: string;
  readonly activeSemanticEmbeddingSpaceKey?: string;
  readonly dirtyFromSequence?: number;
  readonly fullRebuildRequired: boolean;
  readonly chunkerVersion: number;
  readonly projectionSchemaVersion: number;
  readonly extractionPolicyVersion: number;
  readonly attemptCount: number;
  readonly updatedAt: Date;
}

export interface ConversationRecallIndexLease extends ConversationRecallIndexState {
  readonly leaseToken: string;
  readonly recoveredLease: boolean;
}

export interface ConversationRecallEmbeddingLease {
  readonly chunkId: string;
  readonly conversationId: string;
  readonly generationId?: string;
  readonly embeddingSpaceKey?: string;
  /** @deprecated Use generationId. */
  readonly embeddingKey?: string;
  readonly model: string;
  readonly contentHash: string;
  readonly embeddingText: string;
  readonly attemptCount: number;
  readonly leaseToken: string;
  readonly recoveredLease: boolean;
}

export interface ConversationRecallWorkerCycleResult {
  readonly reconciled: number;
  readonly conversationsClaimed: number;
  readonly lexicalPublished: number;
  readonly embeddingProjectionsReconciled: number;
  readonly embeddingsClaimed: number;
  readonly embeddingsCompleted: number;
  readonly semanticPublished: number;
  readonly failed: number;
  readonly staleCompletions: number;
}

export interface ConversationRecallCanonicalConversation {
  readonly conversation: Conversation & { readonly id: string };
  readonly messages: readonly Message[];
}

/** Legacy turns with no dated receipt retain their text and sequence. */
export type ConversationRecallHistoryMessage = Omit<ConversationRecallEvidenceMessage, "createdAt"> & {
  readonly createdAt?: Date;
};

export interface ConversationRecallRecentConversation {
  readonly evidence?: readonly ConversationRecallHistoryMessage[];
  readonly incomplete?: boolean;
  readonly conversationId: string;
  readonly title: string;
  readonly createdAt: Date;
  readonly lastActivityAt: Date;
}

export interface ConversationRecallHistoryPage {
  readonly conversationId: string;
  readonly title: string;
  readonly messages: readonly ConversationRecallHistoryMessage[];
  readonly nextBeforeSequence?: number;
  readonly nextCursor?: string;
}

export interface ConversationRecallProjectionStats {
  readonly embeddingRequired?: number;
  readonly dirty: number;
  readonly processing: number;
  readonly embeddingPending: number;
  readonly embeddingReady: number;
  readonly embeddingFailed: number;
  readonly oldestDirtyAt?: Date;
}
