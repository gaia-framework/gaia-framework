import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import type { EmbeddingService } from '../../../domain/services/memory/EmbeddingService.js';
import type { EmbeddingProjectionGenerationRepository } from '../../../domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js';
import type { EmbeddingResult } from '../../../domain/models/embeddings/EmbeddingProfile.js';
import {
  DocumentFailure,
  type KnowledgeDocument,
  type PreparedDocumentEmbeddings,
} from '../../../domain/models/knowledge/KnowledgeDocument.js';
import {
  EMBEDDING_CHUNKER_VERSION,
  MAX_EMBEDDING_INPUT_CHARACTERS,
} from '../../../domain/services/memory/EmbeddingTextChunker.js';
import CoreTypes from '../../../infrastructure/di/types.js';
import { waitForSharedPromise } from '../../../../shared/runtime/waitForSharedPromise.js';

@injectable()
export class DocumentEmbeddingPreparation {
  constructor(
    @inject(CoreTypes.EmbeddingService) private readonly embeddings: EmbeddingService,
    @inject(CoreTypes.EmbeddingProjectionGenerationRepository)
    private readonly generations: EmbeddingProjectionGenerationRepository,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
  ) {}

  async prepare(document: KnowledgeDocument, signal: AbortSignal): Promise<PreparedDocumentEmbeddings> {
    signal.throwIfAborted();
    // Include page labels and separators in the same budget enforced by the embedding chunker.
    const text = document
      .extracted!.pages.map((page) => `[Page ${page.pageNumber}]\n${page.text}`)
      .join('\n\n');
    if (text.length > MAX_EMBEDDING_INPUT_CHARACTERS) {
      throw new DocumentFailure('document_too_much_text', 'Split this document into smaller files.');
    }

    const space = await waitForSharedPromise(
      this.embeddings.resolveSpace({ profile: this.config.getOptionalString('ai.embeddings.features.knowledge') }),
      signal,
    );
    signal.throwIfAborted();
    const target = await waitForSharedPromise(
      this.generations.ensureTarget({
        feature: 'knowledge',
        scopeKey: document.userId,
        space,
        sourceSchemaVersion: 1,
        chunkerVersion: EMBEDDING_CHUNKER_VERSION,
        projectionVersion: 1,
      }),
      signal,
    );
    signal.throwIfAborted();
    const generations = [target.activeGeneration, target.buildingGeneration].filter(
      (g): g is NonNullable<typeof g> => g != null,
    );
    const selected = generations.find((g) => g.embeddingSpaceKey === space.key);
    if (!selected) throw new Error('document_embedding_generation_missing');

    const results = new Map<string, readonly EmbeddingResult[]>();

    // Keep provider work sequential so active/building generations do not multiply peak memory or requests.
    for (const generation of generations) {
      signal.throwIfAborted();
      const definition = await waitForSharedPromise(this.generations.getSpace(generation.embeddingSpaceKey), signal);
      signal.throwIfAborted();
      if (!definition) throw new Error('document_embedding_space_missing');

      const result = await waitForSharedPromise(
        this.embeddings.embedInSpace(text, 'document', definition, signal),
        signal,
      );
      results.set(generation.id, result);
    }

    signal.throwIfAborted();
    const primary = results.get(selected.id)!;
    return {
      activeGenerationId: selected.id,
      chunks: primary.map((chunk, index) => ({
        text: chunk.text,
        chunkIndex: chunk.chunkIndex,
        projections: generations.map((generation) => {
          const result = results.get(generation.id)?.[index];
          if (result?.text !== chunk.text) throw new Error('document_embedding_chunk_mismatch');

          return {
            generationId: generation.id,
            embeddingSpaceKey: result.space.key,
            model: result.space.model,
            dimension: result.space.dimension,
            embedding: result.embedding,
          };
        }),
      })),
    };
  }
}
