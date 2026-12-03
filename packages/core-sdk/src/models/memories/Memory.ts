export interface Memory {
  id: string;
  content: string;
  userId: string;
  projectId?: string | null;
  sourceConversationId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface MemoryPage {
  memories: Memory[];
  total: number;
  nextCursor?: string;
}

export interface ListMemoriesOptions {
  projectId?: string | null;
  query?: string;
  limit?: number;
  cursor?: string;
}

export interface UpdateMemoryInput {
  memory: string;
}

export interface ClearMemoriesResult {
  deletedCount: number;
}
