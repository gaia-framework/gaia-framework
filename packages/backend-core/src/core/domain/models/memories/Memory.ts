import type { ContextScope } from '../projects/ContextScope.js';
export interface Memory {
  id: string;
  content: string;
  projectId?: string | null;
  sourceConversationId?: string | null;
  userId: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface CreateMemoryInput {
  readonly contextScope?: ContextScope;
  readonly sourceConversationId?: string;
  readonly userId: string;
  readonly content: string;
}

export interface UpdateMemoryInput extends CreateMemoryInput {
  readonly id: string;
}

export interface MemoryManagementCursor {
  readonly updatedAt: Date;
  readonly createdAt: Date;
  readonly id: string;
}

export interface ListMemoriesInput {
  readonly projectId?: string | null;
  readonly contextScope?: ContextScope;
  readonly userId: string;
  readonly query?: string;
  readonly limit: number;
  readonly cursor?: MemoryManagementCursor;
}

export interface MemoryPage {
  readonly memories: Memory[];
  readonly total: number;
  readonly hasMore: boolean;
}

export type UpdateMemoryResult =
  | { readonly status: "updated" | "unchanged"; readonly memory: Memory }
  | { readonly status: "not_found" | "duplicate" };
