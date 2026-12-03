import { createHash } from "node:crypto";

export type EmbeddingInputPurpose = "document" | "query";
export type EmbeddingModality = "text" | "image" | "multimodal";
export type EmbeddingMetric = "cosine" | "dot_product" | "euclidean";
export type EmbeddingNormalization = "provider" | "l2";

export interface EmbeddingProfile {
  readonly id: string;
  readonly model: string;
  readonly dimension: number;
  readonly modality: EmbeddingModality;
  readonly metric: EmbeddingMetric;
  readonly normalization: EmbeddingNormalization;
  readonly documentProfile: string;
  readonly queryProfile: string;
  readonly profileVersion: number;
}

export interface EmbeddingSpaceDefinition extends EmbeddingProfile {
  readonly key: string;
  readonly provider: string;
  readonly providerModel: string;
  readonly definitionHash: string;
}

export interface EmbeddingRequest {
  readonly text: string;
  readonly space: EmbeddingSpaceDefinition;
  readonly purpose: EmbeddingInputPurpose;
  readonly abortSignal?: AbortSignal;
}

export interface EmbeddingResult {
  readonly text: string;
  readonly embedding: readonly number[];
  readonly chunkIndex: number;
  readonly space: EmbeddingSpaceDefinition;
}

export interface EmbeddingProfileSelector {
  readonly profile?: string;
  readonly model?: string;
  readonly dimension?: number;
}

export function createEmbeddingSpace(profile: EmbeddingProfile): EmbeddingSpaceDefinition {
  const separator = profile.model.indexOf("/");
  if (separator <= 0 || separator === profile.model.length - 1) {
    throw new Error("Embedding profile model must use the provider/model format.");
  }

  const provider = profile.model.slice(0, separator);
  const providerModel = profile.model.slice(separator + 1);
  const canonicalDefinition = JSON.stringify({
    provider,
    providerModel,
    dimension: profile.dimension,
    modality: profile.modality,
    metric: profile.metric,
    normalization: profile.normalization,
    documentProfile: profile.documentProfile,
    queryProfile: profile.queryProfile,
    profileVersion: profile.profileVersion,
  });
  const definitionHash = createHash("sha256").update(canonicalDefinition).digest("hex");

  return {
    ...profile,
    provider,
    providerModel,
    key: `es_${definitionHash}`,
    definitionHash,
  };
}

export const DEFAULT_EMBEDDING_PROFILE: EmbeddingProfile = {
  id: "defaultTextRetrieval",
  model: "openai/text-embedding-3-small",
  dimension: 1536,
  modality: "text",
  metric: "cosine",
  normalization: "provider",
  documentProfile: "retrieval_document",
  queryProfile: "retrieval_query",
  profileVersion: 1,
};
