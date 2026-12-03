import { createHash } from "node:crypto";
import OpenAI from "openai";
import type {
  ConversationRecallChunk,
  ConversationRecallSearchFilters,
  RankedConversationRecallChunk,
} from "./ConversationRecallEvalTypes.js";

export const CONVERSATION_RECALL_EMBEDDING_MODEL = "openai/text-embedding-3-small";
export const CONVERSATION_RECALL_EMBEDDING_DIMENSION = 1536;

export interface ConversationRecallEmbeddingClient {
  embed(texts: readonly string[], model: string): Promise<readonly (readonly number[])[]>;
}

export class OpenAIConversationRecallEmbeddingClient implements ConversationRecallEmbeddingClient {
  private readonly client: OpenAI;

  constructor(apiKey: string) {
    if (!apiKey.trim()) {
      throw new Error("OPENAI_API_KEY is required for the live conversation recall evaluation");
    }
    this.client = new OpenAI({ apiKey, timeout: 60_000, maxRetries: 2 });
  }

  async embed(texts: readonly string[], model: string): Promise<readonly (readonly number[])[]> {
    requireSupportedEmbeddingModel(model);
    if (texts.length === 0) return [];
    const response = await this.client.embeddings.create({
      model: model.slice("openai/".length),
      input: [...texts],
      encoding_format: "float",
    });
    return response.data
      .sort((left, right) => left.index - right.index)
      .map(item => validateAndNormalizeEmbedding(item.embedding, CONVERSATION_RECALL_EMBEDDING_DIMENSION));
  }
}

export class ConversationRecallSemanticIndex {
  private readonly vectors = new Map<string, readonly number[]>();
  private readonly embeddingCache = new Map<string, readonly number[]>();
  private readonly queryCache = new Map<string, readonly number[]>();

  constructor(
    private readonly chunks: readonly ConversationRecallChunk[],
    private readonly client: ConversationRecallEmbeddingClient,
    private readonly model = CONVERSATION_RECALL_EMBEDDING_MODEL,
  ) {
    requireSupportedEmbeddingModel(model);
  }

  get embeddingCount(): number {
    return this.embeddingCache.size + this.queryCache.size;
  }

  async build(): Promise<void> {
    const missing = this.chunks.filter(chunk => !this.vectors.has(chunk.id));
    const uniqueTexts = new Map<string, string>();
    for (const chunk of missing) {
      const key = embeddingCacheKey(this.model, chunk.embeddingText);
      if (!this.embeddingCache.has(key)) uniqueTexts.set(key, chunk.embeddingText);
    }

    const entries = [...uniqueTexts.entries()];
    for (let offset = 0; offset < entries.length; offset += 64) {
      const batch = entries.slice(offset, offset + 64);
      const vectors = await this.client.embed(batch.map(([, text]) => text), this.model);
      if (vectors.length !== batch.length) {
        throw new Error("Embedding provider returned an unexpected vector count");
      }
      batch.forEach(([key], index) => this.embeddingCache.set(key, vectors[index]));
    }

    for (const chunk of missing) {
      const vector = this.embeddingCache.get(embeddingCacheKey(this.model, chunk.embeddingText));
      if (!vector) throw new Error(`Missing embedding for chunk ${chunk.id}`);
      this.vectors.set(chunk.id, vector);
    }
  }

  async prepareQueries(queries: readonly string[]): Promise<void> {
    const uniqueQueries = new Map<string, string>();
    for (const query of queries) {
      const key = embeddingCacheKey(this.model, query);
      if (!this.queryCache.has(key)) uniqueQueries.set(key, query);
    }
    const entries = [...uniqueQueries.entries()];
    for (let offset = 0; offset < entries.length; offset += 64) {
      const batch = entries.slice(offset, offset + 64);
      const vectors = await this.client.embed(batch.map(([, query]) => query), this.model);
      if (vectors.length !== batch.length) {
        throw new Error("Embedding provider returned an unexpected query vector count");
      }
      batch.forEach(([key], index) => this.queryCache.set(key, vectors[index]));
    }
  }

  async search(
    query: string,
    userId: string,
    limit: number,
    minimumSimilarity: number,
    filters: ConversationRecallSearchFilters = {},
  ): Promise<readonly RankedConversationRecallChunk[]> {
    if (this.vectors.size !== this.chunks.length) {
      await this.build();
    }
    const queryKey = embeddingCacheKey(this.model, query);
    let queryVector = this.queryCache.get(queryKey);
    if (!queryVector) {
      const [embeddedQuery] = await this.client.embed([query], this.model);
      queryVector = embeddedQuery;
      if (queryVector) this.queryCache.set(queryKey, queryVector);
    }
    if (!queryVector) throw new Error("Embedding provider returned no query vector");

    return this.chunks
      .filter(chunk => chunk.accessibleUserIds.includes(userId))
      .filter(chunk => matchesFilters(chunk, filters))
      .map(chunk => ({ chunk, similarity: cosineSimilarity(queryVector, requireVector(this.vectors, chunk.id)) }))
      .filter(candidate => candidate.similarity >= minimumSimilarity)
      .sort((left, right) =>
        right.similarity - left.similarity
        || right.chunk.timestamp.getTime() - left.chunk.timestamp.getTime()
        || left.chunk.conversationId.localeCompare(right.chunk.conversationId)
        || left.chunk.startSequence - right.chunk.startSequence)
      .slice(0, limit)
      .map((candidate, index) => ({
        chunk: candidate.chunk,
        rank: index + 1,
        score: candidate.similarity,
        source: "semantic" as const,
      }));
  }
}

export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (left.length === 0 || left.length !== right.length) {
    throw new Error("Cosine similarity requires equal non-empty vectors");
  }
  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let index = 0; index < left.length; index += 1) {
    if (!Number.isFinite(left[index]) || !Number.isFinite(right[index])) {
      throw new Error("Cosine similarity received a non-finite vector value");
    }
    dot += left[index] * right[index];
    leftMagnitude += left[index] ** 2;
    rightMagnitude += right[index] ** 2;
  }
  const denominator = Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude);
  if (!Number.isFinite(denominator) || denominator === 0) {
    throw new Error("Cosine similarity received a zero-magnitude vector");
  }
  return Math.max(-1, Math.min(1, dot / denominator));
}

export function validateAndNormalizeEmbedding(vector: readonly number[], dimension?: number): readonly number[] {
  if (vector.length === 0 || (dimension !== undefined && vector.length !== dimension)) {
    throw new Error(`Embedding dimension mismatch: expected ${dimension ?? "non-empty"}, received ${vector.length}`);
  }
  if (vector.some(value => !Number.isFinite(value))) {
    throw new Error("Embedding contains a non-finite value");
  }
  const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (!Number.isFinite(magnitude) || magnitude === 0) {
    throw new Error("Embedding has zero magnitude");
  }
  return vector.map(value => value / magnitude);
}

function requireSupportedEmbeddingModel(model: string): void {
  if (model !== CONVERSATION_RECALL_EMBEDDING_MODEL) {
    throw new Error(`Unsupported conversation recall embedding model: ${model}`);
  }
}

function embeddingCacheKey(model: string, text: string): string {
  return `${model}:${createHash("sha256").update(text).digest("hex")}`;
}

function requireVector(vectors: ReadonlyMap<string, readonly number[]>, chunkId: string): readonly number[] {
  const vector = vectors.get(chunkId);
  if (!vector) throw new Error(`Missing vector for chunk ${chunkId}`);
  return vector;
}

function matchesFilters(chunk: ConversationRecallChunk, filters: ConversationRecallSearchFilters): boolean {
  return (!filters.conversationId || chunk.conversationId === filters.conversationId)
    && (!filters.excludeConversationId || chunk.conversationId !== filters.excludeConversationId)
    && (!filters.dateFrom || chunk.timestamp >= filters.dateFrom)
    && (!filters.dateTo || chunk.timestamp <= filters.dateTo);
}
