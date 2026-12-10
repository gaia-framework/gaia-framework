import type { MemorySaveResult } from '../../../domain/models/memories/Memory.js';
import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import {
  CreateMemoryInput,
  ListMemoriesInput,
  Memory,
  MemoryPage,
  UpdateMemoryInput,
  UpdateMemoryResult,
} from "../../../domain/models/memories/Memory.js";
import { MemoryCollectionSummary } from "../../../domain/models/memories/MemorySearch.js";

export interface PersistMemoryInput extends CreateMemoryInput {
  readonly contentHash: string;
}

/**
 * Interface representing a Data Access Object (DAO) for managing memory-related operations.
 */
export interface MemoryDao {
  /**
   * Saves validated memory content for its required owner.
   *
   * @param input - The owned memory content to save.
   * @returns A promise that resolves to the saved memory.
   */
  saveMemory(input: PersistMemoryInput): Promise<MemorySaveResult>;

  /**
   * Retrieves all memories for a specific user.
   * 
   * @param userId - The ID of the user whose memories are to be retrieved.
   * @returns A promise that resolves with the user's memory data.
   */
  getMemoriesByUserId(userId: string, contextScope?: ContextScope): Promise<Memory[]>;

  getCollectionSummary(userId: string, contextScope?: ContextScope): Promise<MemoryCollectionSummary>;

  getRecentMemories(userId: string, limit: number, contextScope?: ContextScope): Promise<Memory[]>;

  listMemories(input: ListMemoriesInput): Promise<MemoryPage>;

  updateMemory(input: UpdateMemoryInput & { readonly contentHash: string }): Promise<UpdateMemoryResult>;

  /**
   * Deletes a memory only when both its ID and owner match.
   *
   * @param id - The ID of the memory to be deleted.
   * @param userId - The required owner of the memory.
   * @returns Whether a matching memory was deleted.
   */
  deleteMemoryForUser(id: string, userId: string, contextScope?: ContextScope): Promise<boolean>;

  moveMemory(id: string, userId: string, projectId: string | null): Promise<boolean>;

  clearMemoriesForUser(userId: string, contextScope?: ContextScope, projectId?: string | null): Promise<number>;
}
