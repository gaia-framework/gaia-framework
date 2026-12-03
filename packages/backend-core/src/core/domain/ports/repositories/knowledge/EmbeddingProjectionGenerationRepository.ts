import type {
  EmbeddingProjectionFeature,
  EmbeddingProjectionTarget,
  EnsureEmbeddingProjectionTargetInput,
} from "../../../models/embeddings/EmbeddingProjectionGeneration.js";
import type { EmbeddingSpaceDefinition } from "../../../models/embeddings/EmbeddingProfile.js";

export interface EmbeddingProjectionGenerationRepository {
  ensureTarget(input: EnsureEmbeddingProjectionTargetInput): Promise<EmbeddingProjectionTarget>;
  getTarget(feature: EmbeddingProjectionFeature, scopeKey: string): Promise<EmbeddingProjectionTarget | null>;
  listTargets(feature?: EmbeddingProjectionFeature): Promise<readonly EmbeddingProjectionTarget[]>;
  getSpace(key: string): Promise<EmbeddingSpaceDefinition | null>;
  validateAndActivate(input: {
    feature: EmbeddingProjectionFeature;
    scopeKey: string;
    generationId: string;
    requiredCount: number;
    readyCount: number;
    failedCount: number;
    selfRetrievalValidated: boolean;
    activationSoakMs?: number;
  }): Promise<boolean>;
  rollback(feature: EmbeddingProjectionFeature, scopeKey: string): Promise<boolean>;
  retireExpired(retentionDays: number, now: Date): Promise<number>;
}
