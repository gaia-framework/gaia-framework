import { inject, injectable } from "inversify";
import { MemoryEmbeddingProjectionLease } from "../../../domain/models/memories/MemoryEmbeddingProjection.js";
import { MemoryEmbeddingProjectionRepository } from "../../../domain/ports/repositories/knowledge/MemoryEmbeddingProjectionRepository.js";
import { EmbeddingService } from "../../../domain/services/memory/EmbeddingService.js";
import { combineMemoryEmbeddingChunks } from "../../../domain/services/memory/MemoryEmbeddingVector.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { MemoryEmbeddingIndexer } from "./MemoryEmbeddingIndexer.js";
import type { EmbeddingProjectionGenerationRepository } from "../../../domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js";

@injectable()
export class MemoryEmbeddingIndexerImpl implements MemoryEmbeddingIndexer {
  constructor(
    @inject(CoreTypes.MemoryEmbeddingProjectionRepository)
    private readonly projectionRepository: MemoryEmbeddingProjectionRepository,
    @inject(CoreTypes.EmbeddingService) private readonly embeddingService: EmbeddingService,
    @inject(CoreTypes.EmbeddingProjectionGenerationRepository) private readonly generations: EmbeddingProjectionGenerationRepository,
  ) {}

  async index(lease: MemoryEmbeddingProjectionLease, abortSignal?: AbortSignal): Promise<boolean> {
    const space = await this.generations.getSpace(lease.embeddingSpaceKey);
    if (!space || space.model !== lease.model) throw new Error("memory_embedding_space_unavailable");
    const vector = combineMemoryEmbeddingChunks((await this.embeddingService.embedInSpace(lease.content, "document", space, abortSignal)).map(result => ({
      text: result.text,
      embedding: [...result.embedding],
      chunkIndex: result.chunkIndex,
      model: result.space.model,
      dimension: result.space.dimension,
      embeddingSpaceKey: result.space.key,
    })));
    abortSignal?.throwIfAborted();
    return this.projectionRepository.completeProjection({
      memoryId: lease.memoryId,
      generationId: lease.generationId,
      embeddingSpaceKey: lease.embeddingSpaceKey,
      model: lease.model,
      contentHash: lease.contentHash,
      leaseToken: lease.leaseToken,
      embedding: vector,
      dimension: vector.length,
      indexedAt: new Date(),
    });
  }
}
