import type { MemorySaveResult } from '../../../../domain/models/memories/Memory.js';
import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';
import { inject, injectable } from "inversify";
import { MemoryDao } from "../../dao/MemoryDao.js";
import {
  CreateMemoryInput,
  ListMemoriesInput,
  Memory,
  MemoryPage,
  UpdateMemoryInput,
  UpdateMemoryResult,
} from "../../../../domain/models/memories/Memory.js";
import CoreTypes from "../../../di/types.js";
import { MemoryRepository } from "../../../../domain/ports/repositories/index.js";
import { MemoryCollectionSummary } from "../../../../domain/models/memories/MemorySearch.js";
import { computeMemoryContentHash } from "../../../../domain/services/memory/MemoryPolicy.js";

@injectable()
export class MemoryRepositoryImpl implements MemoryRepository {
  constructor(
    @inject(CoreTypes.MemoryDao) private readonly memoryDao: MemoryDao
  ) {
  }

  async saveMemory(input: CreateMemoryInput): Promise<MemorySaveResult> {
    return this.memoryDao.saveMemory({
      ...input,
      contentHash: computeMemoryContentHash(input.content),
    });
  }

  async getCollectionSummary(userId: string, contextScope?: ContextScope): Promise<MemoryCollectionSummary> {
    return this.memoryDao.getCollectionSummary(userId, contextScope);
  }

  async getRecentMemories(userId: string, limit: number, contextScope?: ContextScope): Promise<Memory[]> {
    return this.memoryDao.getRecentMemories(userId, limit, contextScope);
  }

  async getMemories(userId: string, contextScope?: ContextScope): Promise<Memory[]> {
    return this.memoryDao.getMemoriesByUserId(userId, contextScope);
  }

  async listMemories(input: ListMemoriesInput): Promise<MemoryPage> {
    return this.memoryDao.listMemories(input);
  }

  async updateMemory(input: UpdateMemoryInput): Promise<UpdateMemoryResult> {
    return this.memoryDao.updateMemory({
      ...input,
      contentHash: computeMemoryContentHash(input.content),
    });
  }

  async deleteMemoryForUser(id: string, userId: string, contextScope?: ContextScope): Promise<boolean> {
    return this.memoryDao.deleteMemoryForUser(id, userId, contextScope);
  }

  moveMemory(id: string, userId: string, projectId: string | null): Promise<boolean> {
    return this.memoryDao.moveMemory(id, userId, projectId);
  }

  async clearMemoriesForUser(userId: string, contextScope?: ContextScope, projectId?: string | null): Promise<number> {
    return this.memoryDao.clearMemoriesForUser(userId, contextScope, projectId);
  }
}
