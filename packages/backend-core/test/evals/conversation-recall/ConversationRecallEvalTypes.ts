import type { Conversation } from "../../../src/core/domain/models/conversation/Conversation.js";
import type { Message, MessageRole } from "../../../src/core/domain/models/messages/Message.js";

export type ConversationChunkStrategy = "message" | "turn" | "window-600" | "window-800";
export type ConversationRecallMode = "lexical" | "semantic" | "hybrid";
export type ConversationRecallSplit = "development" | "holdout";

export interface ConversationRecallFixture {
  readonly conversation: Conversation & { readonly id: string };
  readonly messages: readonly (Message & { readonly id: string; readonly sequence: number })[];
  readonly accessibleUserIds: readonly string[];
  readonly deleted?: boolean;
}

export interface ExtractedConversationMessage {
  readonly id: string;
  readonly conversationId: string;
  readonly sequence: number;
  readonly role: Extract<MessageRole, "user" | "assistant">;
  readonly text: string;
  readonly timestamp: Date;
  readonly contentHash: string;
}

export interface ConversationTurn {
  readonly conversationId: string;
  readonly messages: readonly ExtractedConversationMessage[];
  readonly startSequence: number;
  readonly endSequence: number;
  readonly timestamp: Date;
}

export interface ConversationRecallChunk {
  readonly id: string;
  readonly conversationId: string;
  readonly title: string;
  readonly body: string;
  readonly embeddingText: string;
  readonly sourceMessageIds: readonly string[];
  readonly sourceContentHashes: Readonly<Record<string, string>>;
  readonly sourceSpans: readonly {
    readonly messageId: string;
    readonly startOffset: number;
    readonly endOffset: number;
  }[];
  readonly roles: readonly Extract<MessageRole, "user" | "assistant">[];
  readonly startSequence: number;
  readonly endSequence: number;
  readonly timestamp: Date;
  readonly tokenCount: number;
  readonly accessibleUserIds: readonly string[];
}

export interface RankedConversationRecallChunk {
  readonly chunk: ConversationRecallChunk;
  readonly rank: number;
  readonly score: number;
  readonly source: ConversationRecallMode;
}

export interface ConversationRecallSearchFilters {
  readonly dateFrom?: Date;
  readonly dateTo?: Date;
  readonly conversationId?: string;
  readonly excludeConversationId?: string;
}

export interface ConversationRecallEvalCase {
  readonly id: string;
  readonly split: ConversationRecallSplit;
  readonly critical?: boolean;
  readonly userId: string;
  readonly query: string;
  readonly expectedSources: readonly {
    readonly conversationId: string;
    readonly startSequence: number;
    readonly endSequence: number;
  }[];
  readonly forbiddenConversationIds?: readonly string[];
  readonly dateFrom?: Date;
  readonly dateTo?: Date;
  readonly conversationId?: string;
  readonly excludeConversationId?: string;
  readonly expectNoResults?: boolean;
  readonly maximumExpectedRank?: number;
}

export interface HydratedConversationRecallResult {
  readonly chunkId: string;
  readonly conversationId: string;
  readonly title: string;
  readonly startSequence: number;
  readonly endSequence: number;
  readonly timestamp: Date;
  readonly messages: readonly {
    readonly id: string;
    readonly sequence: number;
    readonly role: Extract<MessageRole, "user" | "assistant">;
    readonly text: string;
    readonly timestamp: Date;
  }[];
  readonly excerptTokenCount: number;
  readonly tokenCount: number;
}

export interface ConversationRecallCaseResult {
  readonly evalCase: ConversationRecallEvalCase;
  readonly rankedChunks: readonly RankedConversationRecallChunk[];
  readonly hydratedResults: readonly HydratedConversationRecallResult[];
  readonly latencyMs: number;
}

export interface ConversationRecallMetrics {
  readonly caseCount: number;
  readonly recallAt1: number;
  readonly recallAt5: number;
  readonly criticalRecallAt5: number;
  readonly meanReciprocalRank: number;
  readonly sequenceWindowCoverage: number;
  readonly forbiddenResultCount: number;
  readonly unauthorizedResultCount: number;
  readonly noMatchFalsePositiveCount: number;
  readonly rankingConstraintViolationCount: number;
  readonly averageChunkTokens: number;
  readonly maximumChunkTokens: number;
  readonly chunkCount: number;
  readonly embeddingCount: number;
  readonly averageReturnedContextTokens: number;
  readonly maximumReturnedContextTokens: number;
  readonly budgetViolationCount: number;
}

export interface TokenCounter {
  count(text: string): number;
  truncate(text: string, maximumTokens: number): string;
  close(): void;
}
