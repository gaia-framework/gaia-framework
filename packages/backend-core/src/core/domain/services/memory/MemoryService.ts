import type { ContextScope } from '../../models/projects/ContextScope.js';
import {
  CreateMemoryInput,
  ListMemoriesInput,
  Memory,
  MemoryPage,
  UpdateMemoryInput,
} from "../../models/memories/Memory.js";

export interface MemoryService {
  createMemory(input: CreateMemoryInput): Promise<Memory>;
  getUserMemories(userId: string, contextScope?: ContextScope): Promise<Memory[]>;
  listMemories(input: ListMemoriesInput): Promise<MemoryPage>;
  updateMemory(input: UpdateMemoryInput): Promise<Memory>;
  deleteMemoryForUser(id: string, userId: string, contextScope?: ContextScope): Promise<boolean>;
  moveMemory(id: string, userId: string, projectId: string | null): Promise<boolean>;

  clearMemoriesForUser(userId: string, contextScope?: ContextScope, projectId?: string | null): Promise<number>;
}
