import type { MemoryAssertionIdentity, MemorySaveResult } from '../../../domain/models/memories/Memory.js';
import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import { MemoryDto } from "../../dtos/index.js";

export interface ListMemoriesOptions {
  readonly commitmentCandidates?: boolean;
  readonly projectId?: string | null;
  readonly query?: string;
  readonly limit?: number;
  readonly cursor?: string;
}

export interface MemoryPageDto {
  readonly memories: MemoryDto[];
  readonly total: number;
  readonly nextCursor?: string;
}

export interface MemoryAppService {
  createMemory(userId: string, memory: string, contextScope?: ContextScope, sourceConversationId?: string, assertion?: MemoryAssertionIdentity): Promise<MemorySaveResult<MemoryDto>>;
  getUserMemories(userId: string): Promise<MemoryDto[]>;
  listMemories(userId: string, options: ListMemoriesOptions): Promise<MemoryPageDto>;
  updateMemory(id: string, userId: string, content: string, contextScope?: ContextScope): Promise<MemoryDto>;
  deleteMemoryForUser(id: string, userId: string, contextScope?: ContextScope): Promise<boolean>;
  moveMemory(id: string, userId: string, projectId: string | null): Promise<boolean>;

  clearMemoriesForUser(userId: string, contextScope?: ContextScope, projectId?: string | null): Promise<number>;
}
