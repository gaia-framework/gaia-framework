import type { MemorySaveResult } from '../../models/memories/Memory.js';
import type { ContextScope } from '../../models/projects/ContextScope.js';
import { inject, injectable } from "inversify";
import {
  CreateMemoryInput,
  ListMemoriesInput,
  Memory,
  MemoryPage,
  UpdateMemoryInput,
} from "../../models/memories/Memory.js";
import { DuplicateMemoryError, MemoryNotFoundError } from "../../errors/MemoryManagementErrors.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { MemoryService } from "./MemoryService.js";
import { MemoryRepository } from "../../ports/repositories/knowledge/MemoryRepository.js";
import { normalizeMemoryContent } from "./MemoryPolicy.js";

@injectable()
export class MemoryServiceImpl implements MemoryService {
  constructor(
    @inject(CoreTypes.MemoryRepository) private readonly memoryRepository: MemoryRepository
  ) {}

  async createMemory(input: CreateMemoryInput): Promise<MemorySaveResult> {
    return this.memoryRepository.saveMemory({
      ...input,
      content: normalizeMemoryContent(input.content),
    });
  }

  async getUserMemories(userId: string, contextScope?: ContextScope): Promise<Memory[]> {
    return this.memoryRepository.getMemories(userId, contextScope);
  }

  async listMemories(input: ListMemoriesInput): Promise<MemoryPage> {
    return this.memoryRepository.listMemories(input);
  }

  async updateMemory(input: UpdateMemoryInput): Promise<Memory> {
    const result = await this.memoryRepository.updateMemory({
      ...input,
      content: normalizeMemoryContent(input.content),
    });
    if (result.status === "updated" || result.status === "unchanged") {
      return result.memory;
    }
    if (result.status === "duplicate") {
      throw new DuplicateMemoryError();
    }
    throw new MemoryNotFoundError();
  }

  async deleteMemoryForUser(id: string, userId: string, contextScope?: ContextScope): Promise<boolean> {
    return this.memoryRepository.deleteMemoryForUser(id, userId, contextScope);
  }

  moveMemory(id: string, userId: string, projectId: string | null): Promise<boolean> {
    return this.memoryRepository.moveMemory(id, userId, projectId);
  }

  async clearMemoriesForUser(userId: string, contextScope?: ContextScope, projectId?: string | null): Promise<number> {
    return this.memoryRepository.clearMemoriesForUser(userId, contextScope, projectId);
  }
}
