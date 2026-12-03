import type { ContextScope } from '../projects/ContextScope.js';
import { Memory } from "./Memory.js";
import type { EmbeddingMetric } from "../embeddings/EmbeddingProfile.js";

export interface MemoryCollectionSummary {
  readonly recordCount: number;
  readonly contentCharacters: number;
}

export interface RankedMemoryCandidate {
  readonly memory: Memory;
  readonly score: number;
}

export interface MemorySemanticSearchInput {
  readonly contextScope?: ContextScope;
  readonly userId: string;
  readonly generationId?: string;
  readonly embeddingSpaceKey?: string;
  readonly metric?: EmbeddingMetric;
  readonly model: string;
  readonly embedding: readonly number[];
  readonly dimension: number;
  readonly minSimilarity: number;
  readonly limit: number;
}

export interface MemorySearchInput {
  readonly contextScope?: ContextScope;
  readonly query: string;
  readonly maxResults?: number;
}

export interface MemorySearchOutput {
  readonly memories: readonly Memory[];
  readonly mode: "lexical" | "hybrid";
}
