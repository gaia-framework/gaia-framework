import type { MemoryAssertionIdentity, MemorySaveResult } from '../../../domain/models/memories/Memory.js';
import type { ContextScopeResolver } from '../../../domain/ports/services/ContextScopeResolver.js';
import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import { inject, injectable, optional } from "inversify";
import type { MemoryChangeListener } from '../../../domain/ports/services/MemoryChangeListener.js';
import { MemoryService } from "../../../domain/services/memory/MemoryService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { MemoryDto } from "../../dtos/index.js";
import { MemoryMapper } from "../../mappers/memories/MemoryMapper.js";
import { ListMemoriesOptions, MemoryAppService, MemoryPageDto } from "./MemoryAppService.js";
import { Memory } from "../../../domain/models/memories/Memory.js";
import { MemoryEmbeddingProjectionRepository } from "../../../domain/ports/repositories/knowledge/MemoryEmbeddingProjectionRepository.js";
import { ConfigService } from "@gaia-framework/config";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { computeMemoryContentHash } from "../../../domain/services/memory/MemoryPolicy.js";
import { decodeMemoryCursor, encodeMemoryCursor } from "./MemoryManagementCursor.js";
import type { EmbeddingService } from "../../../domain/services/memory/EmbeddingService.js";
import type { EmbeddingProjectionGenerationRepository } from "../../../domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js";
import { EMBEDDING_CHUNKER_VERSION } from "../../../domain/services/memory/EmbeddingTextChunker.js";

const DEFAULT_MEMORY_PAGE_SIZE = 50;
const MAX_MEMORY_PAGE_SIZE = 100;

@injectable()
export class MemoryAppServiceImpl implements MemoryAppService {
  constructor(
    @inject(CoreTypes.MemoryService) private readonly memoryService: MemoryService,
    @inject(CoreTypes.MemoryEmbeddingProjectionRepository)
    private readonly projectionRepository: MemoryEmbeddingProjectionRepository,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.EmbeddingService) private readonly embeddingService: EmbeddingService,
    @inject(CoreTypes.EmbeddingProjectionGenerationRepository) private readonly generationRepository: EmbeddingProjectionGenerationRepository,
    @inject(CoreTypes.ContextScopeResolver) private readonly scopes?: ContextScopeResolver,
    @inject(CoreTypes.MemoryChangeListener) @optional() private readonly changes?: MemoryChangeListener,
  ) {}

  async createMemory(userId: string, memory: string, contextScope?: ContextScope, sourceConversationId?: string, assertion?: MemoryAssertionIdentity): Promise<MemorySaveResult<MemoryDto>> {
    const savedMemory = await this.memoryService.createMemory({ userId, content: memory, contextScope, sourceConversationId, ...(assertion && { assertion }) });
    await this.scheduleProjection(savedMemory);
    await this.changes?.changed(userId);
    return { ...MemoryMapper.toDto(savedMemory), saveStatus: savedMemory.saveStatus, ...(savedMemory.assertionVersion && { assertionVersion: savedMemory.assertionVersion }) };
  }

  async getUserMemories(userId: string): Promise<MemoryDto[]> {
    const memories: Memory[] = await this.memoryService.getUserMemories(userId);
    return memories.map(MemoryMapper.toDto);
  }

  async listMemories(userId: string, options: ListMemoriesOptions): Promise<MemoryPageDto> {
    if (options.projectId) await this.scopes!.forProject(userId, options.projectId);
    const query = options.query?.normalize("NFC").trim() || undefined;
    const limit = Math.min(Math.max(options.limit ?? DEFAULT_MEMORY_PAGE_SIZE, 1), MAX_MEMORY_PAGE_SIZE);
    const page = await this.memoryService.listMemories({
      ...(options.commitmentCandidates && { commitmentCandidates: true }),
      userId,
      projectId: options.projectId,
      query,
      limit,
      cursor: options.cursor ? decodeMemoryCursor(options.cursor, query, options.projectId) : undefined,
    });
    const lastMemory = page.memories.at(-1);
    return {
      memories: page.memories.map(MemoryMapper.toDto),
      total: page.total,
      nextCursor: page.hasMore && lastMemory ? encodeMemoryCursor(lastMemory, query, options.projectId) : undefined,
    };
  }

  async updateMemory(id: string, userId: string, content: string, contextScope?: ContextScope): Promise<MemoryDto> {
    const memory = await this.memoryService.updateMemory({ id, userId, content, contextScope });
    await this.scheduleProjection(memory);
    await this.changes?.changed(userId);
    return MemoryMapper.toDto(memory);
  }

  async deleteMemoryForUser(id: string, userId: string, contextScope?: ContextScope): Promise<boolean> {
    const changed = await this.memoryService.deleteMemoryForUser(id, userId, contextScope);
    if (changed) await this.changes?.changed(userId);
    return changed;
  }

  async moveMemory(id: string, userId: string, projectId: string | null): Promise<boolean> {
    await this.scopes!.forProject(userId, projectId);
    const changed = await this.memoryService.moveMemory(id, userId, projectId);
    if (changed) await this.changes?.changed(userId);
    return changed;
  }

  async clearMemoriesForUser(userId: string, contextScope?: ContextScope, projectId?: string | null): Promise<number> {
    if (projectId) await this.scopes!.forProject(userId, projectId);
    const changed = await this.memoryService.clearMemoriesForUser(userId, contextScope, projectId);
    if (changed) await this.changes?.changed(userId);
    return changed;
  }

  private async scheduleProjection(memory: Memory): Promise<void> {
    const semanticMode = this.configService.getOptionalString("memory.search.semantic.mode") ?? "auto";
    if (semanticMode === "disabled" || !(this.configService.getOptionalBoolean("memory.indexing.enabled") ?? true)) {
      return;
    }

    try {
      const profile = this.configService.getOptionalString("ai.embeddings.features.memory") ?? "defaultTextRetrieval";
      const legacyModel = this.configService.getOptionalString("memory.search.semantic.model");
      const space = await this.embeddingService.resolveSpace(legacyModel ? { model: legacyModel } : { profile });
      const target = await this.generationRepository.ensureTarget({
        feature: "memory",
        scopeKey: memory.userId,
        space,
        sourceSchemaVersion: 1,
        chunkerVersion: EMBEDDING_CHUNKER_VERSION,
        projectionVersion: 1,
      });
      for (const generation of [target.activeGeneration, target.buildingGeneration]) {
        if (!generation) continue;
        const generationSpace = await this.generationRepository.getSpace(generation.embeddingSpaceKey);
        if (!generationSpace) continue;
        await this.projectionRepository.ensureProjection({
          memoryId: memory.id,
          userId: memory.userId,
          contentHash: computeMemoryContentHash(memory.content),
          generationId: generation.id,
          embeddingSpaceKey: generationSpace.key,
          model: generationSpace.model,
        });
      }
    } catch (error) {
      this.loggerService.warn("Memory was stored but its embedding projection could not be scheduled", {
        reason: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }
}
