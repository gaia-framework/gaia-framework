import { inject, injectable } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import type { ConversationRecallIndexLease, ConversationRecallSemanticMode, ConversationRecallWorkerCycleResult } from "../../../domain/models/conversation-recall/ConversationRecall.js";
import type { ConversationRecallIndexRepository } from "../../../domain/ports/repositories/conversations/ConversationRecallIndexRepository.js";
import type { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { EmbeddingService } from "../../../domain/services/memory/EmbeddingService.js";
import {
  buildConversationRecallChunks,
  createConversationRecallChunkBuilder,
  combineConversationRecallEmbeddingChunks,
  CONVERSATION_RECALL_CHUNKER_VERSION,
  CONVERSATION_RECALL_EXTRACTION_POLICY_VERSION,
  CONVERSATION_RECALL_PROJECTION_SCHEMA_VERSION,
  resolveConversationRecallRebuildSequence,
  type ConversationRecallChunkingPolicy,
  type ConversationRecallTokenCounter,
} from "../../../domain/services/conversation-recall/ConversationRecallPolicy.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import type { ConversationRecallIndexingWorker } from "./ConversationRecallIndexingWorker.js";
import { startLeaseHeartbeat } from "../../../../shared/runtime/leases/LeaseHeartbeat.js";
import type { EmbeddingProjectionGenerationRepository } from "../../../domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js";
import type { EmbeddingProjectionTarget } from "../../../domain/models/embeddings/EmbeddingProjectionGeneration.js";
import type { EmbeddingSpaceDefinition } from "../../../domain/models/embeddings/EmbeddingProfile.js";

const FAILED_RETRY_INTERVAL_MS = 6 * 60 * 60 * 1_000;
const MAX_RETRY_DELAY_MS = 60 * 60 * 1_000;

@injectable()
export class ConversationRecallIndexingWorkerImpl implements ConversationRecallIndexingWorker {
  constructor(
    @inject(CoreTypes.ConversationRecallIndexRepository) private readonly repository: ConversationRecallIndexRepository,
    @inject(CoreTypes.ConversationRecallTokenCounter) private readonly tokens: ConversationRecallTokenCounter,
    @inject(CoreTypes.EmbeddingService) private readonly embeddings: EmbeddingService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.MetricsService) private readonly metrics: MetricsService,
    @inject(CoreTypes.EmbeddingProjectionGenerationRepository) private readonly generations?: EmbeddingProjectionGenerationRepository,
  ) {}

  async runCycle(now: Date = new Date(), abortSignal?: AbortSignal): Promise<ConversationRecallWorkerCycleResult> {
    const batchSize = this.positiveInteger("conversationRecall.indexing.batchSize", 25);
    const leaseDurationMs = this.positiveInteger("conversationRecall.indexing.leaseDurationMs", 60_000);
    const versions = this.versions();
    const defaultEnabled = this.config.getOptionalBoolean("conversationRecall.userDefaultEnabled") ?? true;
    const result = {
      reconciled: await this.repository.reconcileEligibleConversations(defaultEnabled, batchSize),
      conversationsClaimed: 0,
      lexicalPublished: 0,
      embeddingProjectionsReconciled: 0,
      embeddingsClaimed: 0,
      embeddingsCompleted: 0,
      semanticPublished: 0,
      failed: 0,
      staleCompletions: 0,
    };
    await this.repository.deleteUnneededProjections(defaultEnabled, batchSize);
    const semanticTarget = await this.resolveEmbeddingTarget();
    const activeGeneration = semanticTarget?.target.activeGeneration;
    const activeSpace = activeGeneration ? semanticTarget?.spaces.get(activeGeneration.embeddingSpaceKey) : undefined;
    const leases = await this.repository.claimDirtyConversations({
      defaultEnabled,
      limit: batchSize,
      leaseDurationMs,
      now,
      ...versions,
    });
    result.conversationsClaimed = leases.length;
    for (const lease of leases) {
      abortSignal?.throwIfAborted();
      await this.processConversation(lease, result, now, activeGeneration?.id, activeSpace, versions, leaseDurationMs, abortSignal);
    }

    if (semanticTarget) {
      for (const generation of [semanticTarget.target.activeGeneration, semanticTarget.target.buildingGeneration]) {
        if (!generation) continue;
        const space = semanticTarget.spaces.get(generation.embeddingSpaceKey);
        if (!space) continue;
        result.embeddingProjectionsReconciled += await this.repository.reconcileEmbeddingProjections({
          defaultEnabled,
          generationId: generation.id,
          embeddingSpaceKey: space.key,
          model: space.model,
          limit: batchSize,
          now,
        });
        const embeddingLeases = await this.repository.claimPendingEmbeddings({ defaultEnabled, generationId: generation.id, model: space.model, limit: batchSize, leaseDurationMs, now });
        result.embeddingsClaimed += embeddingLeases.length;
        for (const group of this.partition(embeddingLeases, 4)) {
          await Promise.all(group.map(lease => this.processEmbedding(lease, result, now, leaseDurationMs, defaultEnabled, abortSignal)));
        }
      }
      if (semanticTarget.target.activeGeneration) result.semanticPublished = await this.repository.publishReadySemanticRevisions(semanticTarget.target.activeGeneration.id, batchSize);
      await this.activateBuildingGeneration(semanticTarget.target);
    }
    this.recordMetrics(result, semanticTarget?.target.activeGeneration?.id, now);
    return result;
  }

  private async processConversation(
    lease: Awaited<ReturnType<ConversationRecallIndexRepository["claimDirtyConversations"]>>[number],
    result: MutableCycleResult,
    now: Date,
    generationId?: string,
    embeddingSpace?: EmbeddingSpaceDefinition,
    versions = this.versions(),
    leaseDurationMs = 60_000,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    const heartbeat = startLeaseHeartbeat({
      targetIds: [lease.conversationId],
      leaseDurationMs,
      renew: async (_ids, leaseExpiresAt) => await this.repository.renewConversationLease({
        lease,
        now: new Date(),
        leaseExpiresAt,
      }) ? 1 : 0,
      lostError: "conversation_recall_indexing_lease_lost",
      renewalError: "conversation_recall_indexing_lease_renewal_failed",
    });
    const processingSignal = abortSignal ? AbortSignal.any([abortSignal, heartbeat.signal]) : heartbeat.signal;
    try {
      processingSignal.throwIfAborted();
      const fullRebuildRequired = lease.fullRebuildRequired
        || lease.chunkerVersion !== versions.chunkerVersion
        || lease.projectionSchemaVersion !== versions.projectionSchemaVersion
        || lease.extractionPolicyVersion !== versions.extractionPolicyVersion;
      const projection = await this.prepareProjection({ ...lease, fullRebuildRequired }, processingSignal, {
        targetTokens: this.positiveInteger("conversationRecall.chunking.targetTokens", 600),
        maximumTokens: this.positiveInteger("conversationRecall.chunking.maximumTokens", 900),
        overlapTokens: this.nonNegativeInteger("conversationRecall.chunking.overlapTokens", 150),
        maximumTurns: this.positiveInteger("conversationRecall.chunking.maximumTurns", 8),
      });
      if (!projection) {
        result.staleCompletions += 1;
        return;
      }
      processingSignal.throwIfAborted();
      if (await this.repository.publishLexicalRevision({
        lease,
        ...projection,
        publishedAt: now,
        generationId,
        embeddingSpaceKey: embeddingSpace?.key,
        embeddingModel: embeddingSpace?.model,
      })) {
        await heartbeat.assertOwned();
        result.lexicalPublished += 1;
      }
      else result.staleCompletions += 1;
    } catch (error) {
      if (heartbeat.signal.aborted || abortSignal?.aborted) {
        result.staleCompletions += 1;
        return;
      }
      result.failed += 1;
      const parked = lease.attemptCount >= this.positiveInteger("conversationRecall.indexing.maxAttempts", 8);
      await this.repository.failConversation({
        lease,
        errorCode: this.classifyError(error),
        nextAttemptAt: new Date(now.getTime() + this.retryDelay(lease.attemptCount, parked)),
        failed: parked,
      });
      this.logger.warn("Conversation recall projection failed", {
        errorCode: this.classifyError(error),
      });
    } finally {
      heartbeat.release(lease.conversationId);
      await heartbeat.stop();
    }
  }

  private async prepareProjection(
    lease: ConversationRecallIndexLease,
    signal: AbortSignal,
    policy: ConversationRecallChunkingPolicy,
  ) {
    if (this.repository.openRebuild) {
      const source = await this.repository.openRebuild(lease);
      if (!source) return null;
      const { conversation, pages, prefixLength } = source;
      const append = createConversationRecallChunkBuilder({ conversation, tokens: this.tokens, policy });
      async function* batches() {
        for await (const page of pages) {
          signal.throwIfAborted();
          yield append(page);
        }
        signal.throwIfAborted();
        yield append([], true);
      }
      return { chunks: [], reusedChunkIds: [], rebuild: { prefixLength, chunks: batches(), signal } };
    }

    // Compatibility for independently supplied repositories without snapshot-aware paging.
    const canonical = await this.repository.getCanonicalConversation(lease.conversationId);
    if (!canonical) return null;
    const activeChunks = await this.repository.getActiveChunks(lease.conversationId);
    signal.throwIfAborted();
    const fromSequence = resolveConversationRecallRebuildSequence({ ...lease, activeChunks });
    return {
      reusedChunkIds: activeChunks.filter(chunk => chunk.endSequence < fromSequence).map(chunk => chunk.id),
      chunks: buildConversationRecallChunks({ ...canonical, tokens: this.tokens, policy, fromSequence }),
    };
  }

  private async processEmbedding(
    lease: Awaited<ReturnType<ConversationRecallIndexRepository["claimPendingEmbeddings"]>>[number],
    result: MutableCycleResult,
    now: Date,
    leaseDurationMs: number,
    defaultEnabled: boolean,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    const heartbeat = startLeaseHeartbeat({
      targetIds: [lease.chunkId],
      leaseDurationMs,
      renew: async (_ids, leaseExpiresAt) => await this.repository.renewEmbeddingLease({
        lease,
        now: new Date(),
        leaseExpiresAt,
      }) ? 1 : 0,
      lostError: "conversation_recall_embedding_lease_lost",
      renewalError: "conversation_recall_embedding_lease_renewal_failed",
    });
    const processingSignal = abortSignal ? AbortSignal.any([abortSignal, heartbeat.signal]) : heartbeat.signal;
    try {
      const space = lease.embeddingSpaceKey && this.generations ? await this.generations.getSpace(lease.embeddingSpaceKey) : null;
      if (!await this.repository.canProcessEmbedding(lease, defaultEnabled)) {
        result.staleCompletions += 1;
        return;
      }
      processingSignal.throwIfAborted();
      const vector = combineConversationRecallEmbeddingChunks(space
        ? (await this.embeddings.embedInSpace(lease.embeddingText, "document", space, processingSignal)).map(result => ({ text: result.text, embedding: [...result.embedding], chunkIndex: result.chunkIndex, model: result.space.model, dimension: result.space.dimension, embeddingSpaceKey: result.space.key }))
        : await this.embeddings.createEmbedding(lease.embeddingText, lease.model, processingSignal));
      processingSignal.throwIfAborted();
      if (await this.repository.completeEmbedding({ lease, vector, dimension: vector.length, indexedAt: now })) {
        await heartbeat.assertOwned();
        result.embeddingsCompleted += 1;
      }
      else result.staleCompletions += 1;
    } catch (error) {
      if (heartbeat.signal.aborted || abortSignal?.aborted) {
        result.staleCompletions += 1;
        return;
      }
      result.failed += 1;
      const parked = lease.attemptCount >= this.positiveInteger("conversationRecall.indexing.maxAttempts", 8);
      await this.repository.failEmbedding({
        lease,
        errorCode: this.classifyError(error),
        nextAttemptAt: new Date(now.getTime() + this.retryDelay(lease.attemptCount, parked)),
        failed: parked,
      });
    } finally {
      heartbeat.release(lease.chunkId);
      await heartbeat.stop();
    }
  }

  private async resolveEmbeddingTarget(): Promise<{ target: EmbeddingProjectionTarget; spaces: Map<string, EmbeddingSpaceDefinition> } | undefined> {
    if (this.semanticMode() === "disabled") return undefined;
    try {
      if (!this.generations) return undefined;
      const legacyModel = this.config.getOptionalString("conversationRecall.search.semantic.model");
      const profile = this.config.getOptionalString("ai.embeddings.features.conversationRecall") ?? "defaultTextRetrieval";
      const space = await this.embeddings.resolveSpace(legacyModel ? { model: legacyModel } : { profile });
      const target = await this.generations.ensureTarget({
        feature: "conversation-recall",
        scopeKey: "primary",
        space,
        sourceSchemaVersion: CONVERSATION_RECALL_PROJECTION_SCHEMA_VERSION,
        chunkerVersion: CONVERSATION_RECALL_CHUNKER_VERSION,
        projectionVersion: 1,
      });
      const spaces = new Map<string, EmbeddingSpaceDefinition>();
      for (const generation of [target.activeGeneration, target.buildingGeneration]) {
        if (!generation) continue;
        const resolved = await this.generations.getSpace(generation.embeddingSpaceKey);
        if (resolved) spaces.set(resolved.key, resolved);
      }
      return { target, spaces };
    } catch (error) {
      if (this.semanticMode() === "required") throw error;
      this.logger.warn("Conversation recall semantic indexing is unavailable; lexical indexing will continue", {
        errorCode: "embedding_model_unavailable",
      });
      return undefined;
    }
  }

  private async activateBuildingGeneration(target: EmbeddingProjectionTarget): Promise<void> {
    if (!this.generations || !target.buildingGeneration) return;
    const stats = await this.repository.getStats(target.buildingGeneration.id);
    const requiredCount = stats.embeddingRequired ?? (stats.embeddingPending + stats.embeddingReady + stats.embeddingFailed);
    await this.generations.validateAndActivate({
      feature: "conversation-recall",
      scopeKey: target.scopeKey,
      generationId: target.buildingGeneration.id,
      requiredCount,
      readyCount: stats.embeddingReady,
      failedCount: stats.embeddingFailed,
      selfRetrievalValidated: requiredCount === 0 || (stats.embeddingReady === requiredCount && await this.repository.validateSelfRetrieval(target.buildingGeneration.id)),
      activationSoakMs: this.config.getOptionalNumber("ai.embeddings.activationSoakMs") ?? 0,
    });
  }

  private recordMetrics(result: ConversationRecallWorkerCycleResult, generationId: string | undefined, now: Date): void {
    this.metrics.incrementCounter("gaia.conversation_recall.indexing.cycles");
    this.metrics.incrementCounter("gaia.conversation_recall.indexing.lexical_published", result.lexicalPublished);
    this.metrics.incrementCounter("gaia.conversation_recall.indexing.embedding_projections_reconciled", result.embeddingProjectionsReconciled);
    this.metrics.incrementCounter("gaia.conversation_recall.indexing.embeddings_completed", result.embeddingsCompleted);
    this.metrics.incrementCounter("gaia.conversation_recall.indexing.failed", result.failed);
    void this.repository.getStats(generationId).then(stats => {
      this.metrics.setGauge("gaia.conversation_recall.indexing.queue_depth", stats.dirty + stats.processing + stats.embeddingPending);
      this.metrics.setGauge("gaia.conversation_recall.indexing.embedding_ready", stats.embeddingReady);
      this.metrics.setGauge("gaia.conversation_recall.indexing.embedding_failed", stats.embeddingFailed);
      this.metrics.setGauge("gaia.conversation_recall.indexing.lag_ms", stats.oldestDirtyAt ? Math.max(0, now.getTime() - stats.oldestDirtyAt.getTime()) : 0);
    }).catch(() => undefined);
  }

  private semanticMode(): ConversationRecallSemanticMode { return this.config.getOptional<ConversationRecallSemanticMode>("conversationRecall.search.semantic.mode") ?? "auto"; }
  private versions() { return {
    chunkerVersion: this.positiveInteger("conversationRecall.chunking.version", CONVERSATION_RECALL_CHUNKER_VERSION),
    projectionSchemaVersion: this.positiveInteger("conversationRecall.chunking.projectionSchemaVersion", CONVERSATION_RECALL_PROJECTION_SCHEMA_VERSION),
    extractionPolicyVersion: this.positiveInteger("conversationRecall.chunking.extractionPolicyVersion", CONVERSATION_RECALL_EXTRACTION_POLICY_VERSION),
  }; }
  private positiveInteger(key: string, fallback: number): number { const value = this.config.getOptionalNumber(key); return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback; }
  private nonNegativeInteger(key: string, fallback: number): number { const value = this.config.getOptionalNumber(key); return value !== undefined && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback; }
  private retryDelay(attempt: number, parked: boolean): number { return parked ? FAILED_RETRY_INTERVAL_MS : Math.min(MAX_RETRY_DELAY_MS, 5_000 * 2 ** Math.max(0, attempt - 1)); }
  private classifyError(error: unknown): string {
    const value = error instanceof Error ? error.message.toLocaleLowerCase() : "";
    if (value.includes("vector")) return "invalid_embedding";
    if (value.includes("model")) return "embedding_model_error";
    return "projection_error";
  }
  private partition<T>(values: readonly T[], size: number): T[][] {
    const result: T[][] = [];
    for (let index = 0; index < values.length; index += size) {
      result.push(values.slice(index, index + size));
    }
    return result;
  }
}

type MutableCycleResult = {
  -readonly [K in keyof ConversationRecallWorkerCycleResult]: ConversationRecallWorkerCycleResult[K]
};
