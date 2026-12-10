import type { MemorySaveResult } from '../../../models/memories/Memory.js';
import type { ContextScope } from '../../../models/projects/ContextScope.js';
import {
  CreateMemoryInput,
  ListMemoriesInput,
  Memory,
  MemoryPage,
  UpdateMemoryInput,
  UpdateMemoryResult,
} from "../../../models/memories/Memory.js";
import { MemoryCollectionSummary } from "../../../models/memories/MemorySearch.js";

/**
 * Interface for memory repository operations.
 */
export interface MemoryRepository {
  /**
   * Saves a memory.
   * @param memory - The memory object to be saved.
   * @returns A promise that resolves to the saved memory.
   */
  saveMemory(input: CreateMemoryInput): Promise<MemorySaveResult>;

  /**
   * Retrieves memories for a specific user.
   * @param userId - The ID of the user whose memories are to be retrieved.
   * @returns A promise that resolves to an array of memories.
   */
  getMemories(userId: string, contextScope?: ContextScope): Promise<Memory[]>;

  getCollectionSummary(userId: string, contextScope?: ContextScope): Promise<MemoryCollectionSummary>;

  getRecentMemories(userId: string, limit: number, contextScope?: ContextScope): Promise<Memory[]>;

  listMemories(input: ListMemoriesInput): Promise<MemoryPage>;

  updateMemory(input: UpdateMemoryInput): Promise<UpdateMemoryResult>;

  /**
   * Deletes a memory by its ID.
   * @param id - The ID of the memory to be deleted.
   * @returns A promise that resolves when the memory is deleted.
   */
  deleteMemoryForUser(id: string, userId: string, contextScope?: ContextScope): Promise<boolean>;

  moveMemory(id: string, userId: string, projectId: string | null): Promise<boolean>;

  clearMemoriesForUser(userId: string, contextScope?: ContextScope, projectId?: string | null): Promise<number>;
}
