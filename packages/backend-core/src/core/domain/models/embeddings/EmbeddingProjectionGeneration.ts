import type { EmbeddingSpaceDefinition } from "./EmbeddingProfile.js";

export type EmbeddingProjectionFeature = "knowledge" | "memory" | "conversation-recall";
export type EmbeddingProjectionGenerationStatus = "building" | "active" | "retired" | "failed";

export interface EmbeddingProjectionGeneration {
  readonly id: string;
  readonly feature: EmbeddingProjectionFeature;
  readonly scopeKey: string;
  readonly profileId: string;
  readonly embeddingSpaceKey: string;
  readonly sourceSchemaVersion: number;
  readonly chunkerVersion: number;
  readonly projectionVersion: number;
  readonly status: EmbeddingProjectionGenerationStatus;
  readonly requiredCount: number;
  readonly readyCount: number;
  readonly failedCount: number;
  readonly startedAt: Date;
  readonly validatedAt?: Date | null;
  readonly activatedAt?: Date | null;
  readonly retiredAt?: Date | null;
  readonly failureCode?: string | null;
}

export interface EmbeddingProjectionTarget {
  readonly feature: EmbeddingProjectionFeature;
  readonly scopeKey: string;
  readonly desiredProfileId: string;
  readonly activeGeneration?: EmbeddingProjectionGeneration | null;
  readonly buildingGeneration?: EmbeddingProjectionGeneration | null;
  readonly previousGeneration?: EmbeddingProjectionGeneration | null;
}

export interface EnsureEmbeddingProjectionTargetInput {
  readonly feature: EmbeddingProjectionFeature;
  readonly scopeKey: string;
  readonly space: EmbeddingSpaceDefinition;
  readonly sourceSchemaVersion: number;
  readonly chunkerVersion: number;
  readonly projectionVersion: number;
}
