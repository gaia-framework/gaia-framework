import { recordTelemetry } from "../../../domain/ports/metrics/recordTelemetry.js";
import { contextCounts, recordOperation } from '../../../../shared/utils/diagnostics/RunOperations.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../domain/models/projects/ContextScope.js';
import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { MemorySearchOutput } from "../../../domain/models/memories/MemorySearch.js";
import { MemorySearchRepository } from "../../../domain/ports/repositories/knowledge/MemorySearchRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { EmbeddingService } from "../../../domain/services/memory/EmbeddingService.js";
import { combineMemoryEmbeddingChunks } from "../../../domain/services/memory/MemoryEmbeddingVector.js";
import {
  DEFAULT_MEMORY_SEARCH_RESULTS,
  MAX_MEMORY_SEARCH_QUERY_CHARACTERS,
  MAX_MEMORY_SEARCH_RESULTS,
  normalizeMemorySearchQuery,
} from "../../../domain/services/memory/MemoryPolicy.js";
import { mergeMemorySearchCandidates } from "../../../domain/services/memory/MemorySearchRanking.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { MemorySearchAppService } from "./MemorySearchAppService.js";
import { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import type { EmbeddingProjectionGenerationRepository } from "../../../domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js";

type SemanticMode = "auto" | "required" | "disabled";
const DEFAULT_EMBEDDING_MODEL = "openai/text-embedding-3-small";
const DEFAULT_MIN_SEMANTIC_SIMILARITY = 0.35;

@injectable()
export class MemorySearchAppServiceImpl implements MemorySearchAppService {
  constructor(
    @inject(CoreTypes.MemorySearchRepository) private readonly memorySearchRepository: MemorySearchRepository,
    @inject(CoreTypes.EmbeddingService) private readonly embeddingService: EmbeddingService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService) private readonly metricsService: MetricsService,
    @inject(CoreTypes.EmbeddingProjectionGenerationRepository) private readonly generations?: EmbeddingProjectionGenerationRepository,
  ) {}

  async search(userId: string, input: { query: string; maxResults?: number; contextScope?: ContextScope }): Promise<MemorySearchOutput> {
    const startedAt = Date.now();
    const query = normalizeMemorySearchQuery(
      input.query,
      Math.min(
        MAX_MEMORY_SEARCH_QUERY_CHARACTERS,
        this.getPositiveInteger("memory.search.maxQueryCharacters", MAX_MEMORY_SEARCH_QUERY_CHARACTERS),
      ),
    );
    const maxResults = this.normalizeResultLimit(input.maxResults);
    const lexicalCandidates = await this.memorySearchRepository.searchLexical(
      userId,
      query,
      this.getPositiveInteger("memory.search.lexicalCandidates", 24),
      input.contextScope ?? PERSONAL_CONTEXT_SCOPE,
    );

    if (this.getSemanticMode() === "disabled") {
      const result = {
        memories: await this.memorySearchRepository.revalidate(userId,
          mergeMemorySearchCandidates(lexicalCandidates, [], maxResults), input.contextScope ?? PERSONAL_CONTEXT_SCOPE),
        mode: "lexical" as const,
      };
      this.recordMetrics(result.mode, lexicalCandidates.length, 0, result.memories.length, startedAt, "semantic_disabled");
      return result;
    }

    try {
      const target = this.generations ? await this.generations.getTarget("memory", userId) : null;
      if (this.generations && !target?.activeGeneration) {
        const result = {
          memories: await this.memorySearchRepository.revalidate(userId,
          mergeMemorySearchCandidates(lexicalCandidates, [], maxResults), input.contextScope ?? PERSONAL_CONTEXT_SCOPE),
          mode: "lexical" as const,
        };
        this.recordMetrics(result.mode, lexicalCandidates.length, 0, result.memories.length, startedAt, "no_active_generation");
        return result;
      }
      const space = target?.activeGeneration && this.generations
        ? await this.generations.getSpace(target.activeGeneration.embeddingSpaceKey)
        : null;
      const model = space?.model ?? this.getEmbeddingModel();
      const vector = combineMemoryEmbeddingChunks(space
        ? (await this.embeddingService.embedInSpace(query, "query", space)).map(result => ({ text: result.text, embedding: [...result.embedding], chunkIndex: result.chunkIndex, model: result.space.model, dimension: result.space.dimension, embeddingSpaceKey: result.space.key }))
        : await this.embeddingService.createEmbedding(query, model));
      const minSimilarity = this.getSimilarityThreshold();
      const semanticCandidates = (await this.memorySearchRepository.searchSemantic({
        userId,
        contextScope: input.contextScope ?? PERSONAL_CONTEXT_SCOPE,
        generationId: target?.activeGeneration?.id,
        embeddingSpaceKey: space?.key,
        metric: space?.metric ?? "cosine",
        model,
        embedding: vector,
        dimension: vector.length,
        minSimilarity,
        limit: this.getPositiveInteger("memory.search.semanticCandidates", 24),
      })).filter(candidate => Number.isFinite(candidate.score) && candidate.score >= minSimilarity);

      const result = {
        memories: await this.memorySearchRepository.revalidate(userId,
          mergeMemorySearchCandidates(lexicalCandidates, semanticCandidates, maxResults), input.contextScope ?? PERSONAL_CONTEXT_SCOPE),
        mode: "hybrid" as const,
      };
      this.recordMetrics(result.mode, lexicalCandidates.length, semanticCandidates.length, result.memories.length, startedAt);
      return result;
    } catch (error) {
      if (this.getSemanticMode() === "required") {
        throw error;
      }

      this.loggerService.warn("Semantic memory search is unavailable; using lexical results", {
        reason: "semantic_fallback",
      });
      const result = {
        memories: await this.memorySearchRepository.revalidate(userId,
          mergeMemorySearchCandidates(lexicalCandidates, [], maxResults), input.contextScope ?? PERSONAL_CONTEXT_SCOPE),
        mode: "lexical" as const,
      };
      this.recordMetrics(result.mode, lexicalCandidates.length, 0, result.memories.length, startedAt, "semantic_fallback");
      return result;
    }
  }

  async validateSemanticConfiguration(): Promise<boolean> {
    if (this.getSemanticMode() === "disabled") {
      return false;
    }

    const profile = this.configService.getOptionalString("ai.embeddings.features.memory") ?? "defaultTextRetrieval";
    const legacyModel = this.configService.getOptionalString("memory.search.semantic.model");
    try {
      await this.embeddingService.resolveSpace(legacyModel ? { model: legacyModel } : { profile });
    } catch (error) {
      if (this.getSemanticMode() === "required") {
        throw error;
      }
      this.loggerService.warn("Semantic memory search is disabled because its profile is unavailable", { profile });
      return false;
    }
    return true;
  }

  private getSemanticMode(): SemanticMode {
    return this.configService.getOptional<SemanticMode>("memory.search.semantic.mode") ?? "auto";
  }

  private getEmbeddingModel(): string {
    return this.configService.getOptionalString("memory.search.semantic.model") ?? DEFAULT_EMBEDDING_MODEL;
  }

  private normalizeResultLimit(value?: number): number {
    const configuredDefault = this.getPositiveInteger("memory.search.defaultResults", DEFAULT_MEMORY_SEARCH_RESULTS);
    const configuredMaximum = Math.min(
      MAX_MEMORY_SEARCH_RESULTS,
      this.getPositiveInteger("memory.search.maxResults", MAX_MEMORY_SEARCH_RESULTS),
    );
    const requested = value !== undefined && Number.isFinite(value) ? value : configuredDefault;
    return Math.min(configuredMaximum, Math.max(1, Math.floor(requested)));
  }

  private recordMetrics(
    mode: "lexical" | "hybrid",
    lexicalCandidates: number,
    semanticCandidates: number,
    resultCount: number,
    startedAt: number,
    reason?: "semantic_disabled" | "no_active_generation" | "semantic_fallback",
  ): void {
    contextCounts({ lexicalCandidates, semanticCandidates, returnedMemories: resultCount });
    recordOperation({
      kind: 'retrieval', name: 'memory_search', at: new Date(startedAt).toISOString(),
      durationMs: Math.max(0, Date.now() - startedAt), status: mode, reason,
    });
    recordTelemetry(() => {
      if (reason) this.metricsService.incrementCounter("gaia.memory.search.lexical_reasons", 1, { reason });
      this.metricsService.incrementCounter("gaia.memory.search.requests", 1, { mode });
      this.metricsService.recordHistogram("gaia.memory.search.duration_ms", Date.now() - startedAt, { mode });
      this.metricsService.recordHistogram("gaia.memory.search.lexical_candidates", lexicalCandidates, { mode });
      this.metricsService.recordHistogram("gaia.memory.search.semantic_candidates", semanticCandidates, { mode });
      this.metricsService.recordHistogram("gaia.memory.search.results", resultCount, { mode });
    });
  }

  private getSimilarityThreshold(): number {
    const configured = this.configService.getOptionalNumber("memory.search.minSemanticSimilarity")
      ?? DEFAULT_MIN_SEMANTIC_SIMILARITY;
    return Number.isFinite(configured)
      ? Math.min(1, Math.max(-1, configured))
      : DEFAULT_MIN_SEMANTIC_SIMILARITY;
  }

  private getPositiveInteger(key: string, fallback: number): number {
    const configured = this.configService.getOptionalNumber(key);
    return configured !== undefined && Number.isFinite(configured) && configured > 0
      ? Math.floor(configured)
      : fallback;
  }
}
