import { PERSONAL_CONTEXT_SCOPE } from '../../models/projects/ContextScope.js';
import type { ContextScope } from '../../models/projects/ContextScope.js';
import type { KnowledgeImportPage } from "../../models/embeddings/KnowledgeImport.js";
import { inject, injectable } from 'inversify';
import { EmbeddingModelInfo } from '../../models/embeddings/EmbeddingModelInfo.js';
import { SimilarEmbedding } from '../../models/embeddings/SimilarEmbedding.js';
import { TextEmbedding, TextEmbeddingChunk } from '../../models/embeddings/TextEmbedding.js';
import { v4 as uuidv4 } from 'uuid';
import CoreTypes from '../../../infrastructure/di/types.js';
import { EmbeddingProviderRegistry } from '../../ports/ai/embedding/EmbeddingProviderRegistry.js';
import { EmbeddingService } from './EmbeddingService.js';
import { EmbeddingRepository } from '../../ports/repositories/knowledge/EmbeddingRepository.js';
import { ConfigService } from '@gaia-framework/config';
import {
  DEFAULT_EMBEDDING_PROFILE,
  EmbeddingInputPurpose,
  EmbeddingProfile,
  EmbeddingProfileSelector,
  EmbeddingResult,
  EmbeddingSpaceDefinition,
  createEmbeddingSpace,
} from '../../models/embeddings/EmbeddingProfile.js';
import { EmbeddingFailure } from '../../models/embeddings/EmbeddingFailure.js';
import { validateEmbeddingResults } from './EmbeddingVectorPolicy.js';
import { chunkEmbeddingText } from './EmbeddingTextChunker.js';
import { EMBEDDING_CHUNKER_VERSION } from './EmbeddingTextChunker.js';
import type { EmbeddingProjectionGenerationRepository } from '../../ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js';
import type { MetricsService } from '../../ports/metrics/MetricsService.js';
import { waitForSharedPromise } from '../../../../shared/runtime/waitForSharedPromise.js';

@injectable()
export class EmbeddingServiceImpl implements EmbeddingService {
  constructor(
    @inject(CoreTypes.EmbeddingServiceRegistry) private readonly embeddingServiceRegistry: EmbeddingProviderRegistry,
    @inject(CoreTypes.EmbeddingRepository) private readonly embeddingRepository: EmbeddingRepository,
    @inject(CoreTypes.ConfigService) private readonly configService?: ConfigService,
    @inject(CoreTypes.EmbeddingProjectionGenerationRepository) private readonly generationRepository?: EmbeddingProjectionGenerationRepository,
    @inject(CoreTypes.MetricsService) private readonly metrics?: MetricsService,
  ) {
  }

  listKnowledgeImports(userId: string, offset: number, limit: number): Promise<KnowledgeImportPage> {
    return this.embeddingRepository.listKnowledgeImports(userId, offset, limit);
  }

  deleteKnowledgeImport(userId: string, id: string): Promise<boolean> {
    return this.embeddingRepository.deleteKnowledgeImport(userId, id);
  }

  async resolveSpace(selector: EmbeddingProfileSelector = {}): Promise<EmbeddingSpaceDefinition> {
    const profiles = this.readProfiles();
    const defaultProfileId = this.configService?.getOptionalString('ai.embeddings.defaultProfile') ?? DEFAULT_EMBEDDING_PROFILE.id;
    let profile = profiles.get(selector.profile ?? defaultProfileId);

    if (selector.profile && !profile) {
      throw new EmbeddingFailure('embedding_configuration_error', 'The requested embedding profile is not configured.', false);
    }
    if (!profile) profile = DEFAULT_EMBEDDING_PROFILE;

    if (selector.model && selector.profile && selector.model !== profile.model) {
      throw new EmbeddingFailure('embedding_rejected', 'Embedding profile and model selectors conflict.', false);
    }

    const modelId = selector.model ?? profile.model;
    const model = (await this.getModels()).find(candidate => candidate.id === modelId);
    if (!model) throw new EmbeddingFailure('embedding_configuration_error', 'The requested embedding model is not available.', false);

    const defaultDimension = model.defaultDimension ?? model.dimension;
    if (!defaultDimension) throw new EmbeddingFailure('embedding_configuration_error', 'The embedding model has no default dimension.', false);
    const dimension = selector.dimension ?? (selector.model && !selector.profile ? defaultDimension : profile.dimension);
    const supportedDimensions = model.supportedDimensions ?? [defaultDimension];
    if (!supportedDimensions.includes(dimension)) {
      throw new EmbeddingFailure('embedding_rejected', 'The requested embedding dimension is not supported by this model.', false);
    }

    return createEmbeddingSpace({ ...profile, model: modelId, dimension });
  }

  async embedText(
    text: string,
    purpose: EmbeddingInputPurpose,
    selector: EmbeddingProfileSelector = {},
    abortSignal?: AbortSignal,
  ): Promise<readonly EmbeddingResult[]> {
    if (abortSignal?.aborted) throw new EmbeddingFailure('embedding_cancelled', 'Embedding generation was cancelled.', false);
    const space = await this.resolveSpace(selector);
    if (space.modality !== 'text') {
      throw new EmbeddingFailure('embedding_rejected', 'Public embedding input currently supports text profiles only.', false);
    }

    return this.embedInSpace(text, purpose, space, abortSignal);
  }

  async embedInSpace(
    text: string,
    purpose: EmbeddingInputPurpose,
    space: EmbeddingSpaceDefinition,
    abortSignal?: AbortSignal,
  ): Promise<readonly EmbeddingResult[]> {
    const provider = this.embeddingServiceRegistry.getProvider(space.provider);
    if (!provider.enabled) throw new EmbeddingFailure('embedding_configuration_error', 'The selected embedding provider is not enabled.', false);
    const timeoutMs = this.configService?.getOptionalNumber('ai.embeddings.requestTimeoutMs') ?? 30_000;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = abortSignal ? AbortSignal.any([abortSignal, timeoutSignal]) : timeoutSignal;
    const results: EmbeddingResult[] = [];
    for (const chunk of chunkEmbeddingText(text)) {
      const startedAt = performance.now();
      let providerResults: readonly EmbeddingResult[];
      try {
        signal.throwIfAborted();
        providerResults = await waitForSharedPromise(
          provider.embed({ text: chunk.text, space, purpose, abortSignal: signal }),
          signal,
        );
        signal.throwIfAborted();
        this.recordProviderOutcome(space.provider, purpose, "success", startedAt);
      } catch (error) {
        if (abortSignal?.aborted) {
          this.recordProviderOutcome(space.provider, purpose, "cancelled", startedAt);
          throw new EmbeddingFailure('embedding_cancelled', 'Embedding generation was cancelled.', false, { cause: error });
        }
        if (timeoutSignal.aborted) {
          this.recordProviderOutcome(space.provider, purpose, "timeout", startedAt);
          throw new EmbeddingFailure('embedding_timeout', 'Embedding generation timed out.', true, { cause: error });
        }
        this.recordProviderOutcome(space.provider, purpose, error instanceof EmbeddingFailure ? error.code : "provider_failure", startedAt);
        throw error;
      }
      const [result] = providerResults;
      if (!result) throw new EmbeddingFailure('embedding_invalid_response', 'The embedding provider returned no result.', true);
      results.push({ ...result, chunkIndex: chunk.index });
    }
    return validateEmbeddingResults(results, space);
  }

  private recordProviderOutcome(provider: string, purpose: EmbeddingInputPurpose, outcome: string, startedAt: number): void {
    const attributes = { provider, purpose, outcome };
    this.metrics?.incrementCounter('gaia.embedding.provider.requests', 1, attributes);
    this.metrics?.recordHistogram('gaia.embedding.provider.duration_ms', Math.max(0, performance.now() - startedAt), attributes);
  }

  async createEmbedding(text: string, model?: string, abortSignal?: AbortSignal): Promise<TextEmbeddingChunk[]> {
    const results = await this.embedText(text, 'document', model ? { model } : {}, abortSignal);
    return results.map(result => ({
      text: result.text,
      embedding: [...result.embedding],
      chunkIndex: result.chunkIndex,
      model: result.space.model,
      dimension: result.space.dimension,
      embeddingSpaceKey: result.space.key,
    }));
  }

  async createAndStoreEmbedding(
    text: string,
    userId: string,
    model?: string,
    profile?: string,
    dimension?: number,
    abortSignal?: AbortSignal,
    sourceName?: string,
  ): Promise<TextEmbedding[]> {
    this.ensureImportActive(abortSignal);

    if (!this.generationRepository) {
      const embeddingChunks = await this.createEmbedding(text, model, abortSignal);
      this.ensureImportActive(abortSignal);
      const chunkGroupId = uuidv4();
      const createdEmbeddings: TextEmbedding[] = [];

      for (const chunk of embeddingChunks) {
        const saved = await this.embeddingRepository.saveEmbedding(
          chunk.text, chunk.embedding, userId, chunk.chunkIndex, chunkGroupId, chunk.model, sourceName,
        );
        createdEmbeddings.push(saved);
      }

      return createdEmbeddings;
    }

    const selector = model || profile || dimension
      ? { model, profile, dimension }
      : { profile: this.featureProfile('knowledge') };
    const desiredSpace = await this.resolveSpace(selector);
    const target = await this.generationRepository.ensureTarget({
      feature: 'knowledge',
      scopeKey: userId,
      space: desiredSpace,
      sourceSchemaVersion: 1,
      chunkerVersion: EMBEDDING_CHUNKER_VERSION,
      projectionVersion: 1,
    });
    const generations = [target.activeGeneration, target.buildingGeneration].filter((generation): generation is NonNullable<typeof generation> => Boolean(generation));
    const responseGeneration = generations.find(generation => generation.embeddingSpaceKey === desiredSpace.key);
    if (!responseGeneration) throw new EmbeddingFailure('embedding_configuration_error', 'The requested knowledge embedding generation is unavailable.', false);
    const byGeneration = new Map<string, readonly EmbeddingResult[]>();
    for (const generation of generations) {
      const space = await this.generationRepository.getSpace(generation.embeddingSpaceKey);
      if (!space) throw new EmbeddingFailure('embedding_configuration_error', 'The embedding space is unavailable.', false);
      byGeneration.set(generation.id, await this.embedInSpace(text, 'document', space, abortSignal));
    }

    const responseResults = byGeneration.get(responseGeneration.id)!;
    const chunks = responseResults.map((responseResult, index) => ({
      text: responseResult.text,
      chunkIndex: responseResult.chunkIndex,
      projections: generations.map(generation => {
        const result = byGeneration.get(generation.id)?.[index];
        if (!result) throw new EmbeddingFailure('embedding_invalid_response', 'Embedding providers returned inconsistent chunk counts.', true);
        return {
          generationId: generation.id,
          embeddingSpaceKey: result.space.key,
          model: result.space.model,
          dimension: result.space.dimension,
          embedding: result.embedding,
        };
      }),
    }));

    this.ensureImportActive(abortSignal);
    const created = await this.embeddingRepository.saveEmbeddingSet({
      userId,
      chunkGroupId: uuidv4(),
      activeGenerationId: responseGeneration.id,
      chunks,
      sourceName,
    });

    if (target.buildingGeneration) await this.tryActivateKnowledgeGeneration(userId, target.buildingGeneration.id, byGeneration.get(target.buildingGeneration.id)?.[0]);

    return created;
  }

  private ensureImportActive(signal?: AbortSignal): void {
    if (signal?.aborted) {
      throw new EmbeddingFailure('embedding_cancelled', 'Knowledge import was cancelled.', false);
    }
  }

  async searchSimilarText(
    query: string,
    k: number,
    userId: string,
    selector: EmbeddingProfileSelector = {},
    abortSignal?: AbortSignal,
    contextScope: ContextScope = PERSONAL_CONTEXT_SCOPE,
  ): Promise<SimilarEmbedding[]> {
    if (!this.generationRepository) {
      const [embedding] = await this.embedText(query, 'query', selector, abortSignal);
      return embedding ? this.findSimilarEmbeddings([...embedding.embedding], k, userId, contextScope) : [];
    }
    const target = await this.generationRepository.getTarget('knowledge', userId);
    if (!target?.activeGeneration) return [];
    const space = await this.generationRepository.getSpace(target.activeGeneration.embeddingSpaceKey);
    if (!space) throw new EmbeddingFailure('embedding_configuration_error', 'The active knowledge embedding space is unavailable.', false);
    if (selector.profile || selector.model || selector.dimension) {
      const requested = await this.resolveSpace(selector);
      if (requested.key !== space.key) throw new EmbeddingFailure('embedding_rejected', 'The requested embedding space is not active for this knowledge scope.', false);
    }
    const [queryResult] = await this.embedInSpace(query, 'query', space, abortSignal);
    if (!queryResult) return [];
    return this.embeddingRepository.findSimilarEmbeddingsInGeneration({
      contextScope,
      embedding: queryResult.embedding,
      k,
      userId,
        generationId: target.activeGeneration.id,
        embeddingSpaceKey: space.key,
        metric: space.metric,
    });
  }

  async findSimilarEmbeddings(
    embedding: number[],
    k: number,
    userId: string,
    contextScope: ContextScope = PERSONAL_CONTEXT_SCOPE,
  ): Promise<SimilarEmbedding[]> {
    return this.embeddingRepository.findSimilarEmbeddings(embedding, k, userId, contextScope);
  }

  async getModels(): Promise<EmbeddingModelInfo[]> {
    return this.embeddingServiceRegistry.getAllModels();
  }

  private readProfiles(): Map<string, EmbeddingProfile> {
    const configured = this.configService?.getOptional<Record<string, Partial<EmbeddingProfile>>>('ai.embeddings.profiles') ?? {};
    const profiles = new Map<string, EmbeddingProfile>([[DEFAULT_EMBEDDING_PROFILE.id, DEFAULT_EMBEDDING_PROFILE]]);
    for (const [id, candidateValue] of Object.entries(configured)) {
      const candidate = candidateValue as Partial<EmbeddingProfile>;
      profiles.set(id, {
        ...DEFAULT_EMBEDDING_PROFILE,
        ...candidate,
        id,
      });
    }
    return profiles;
  }

  private featureProfile(feature: 'knowledge' | 'memory' | 'conversationRecall'): string {
    return this.configService?.getOptionalString(`ai.embeddings.features.${feature}`) ?? DEFAULT_EMBEDDING_PROFILE.id;
  }

  private async tryActivateKnowledgeGeneration(userId: string, generationId: string, sample?: EmbeddingResult): Promise<void> {
    if (!this.generationRepository) return;
    const coverage = await this.embeddingRepository.getGenerationCoverage(generationId, userId);
    let selfRetrievalValidated = coverage.requiredCount === 0;
    if (sample && coverage.readyCount === coverage.requiredCount && coverage.failedCount === 0) {
      selfRetrievalValidated = await this.embeddingRepository.validateGenerationSelfRetrieval(
        generationId,
        userId,
        sample.space.metric,
      );
    }
    await this.generationRepository.validateAndActivate({
      feature: 'knowledge',
      scopeKey: userId,
      generationId,
      ...coverage,
      selfRetrievalValidated,
      activationSoakMs: this.configService?.getOptionalNumber('ai.embeddings.activationSoakMs') ?? 0,
    });
  }
}
