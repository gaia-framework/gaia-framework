export interface MemoryDto {
  id: string;
  content: string;
  userId: string;
  projectId?: string | null;
  sourceConversationId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}
