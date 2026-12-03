import { Prompt } from "../../../domain/models/prompts/Prompt.js";

export interface PromptsDao {
  create(prompt: Omit<Prompt, 'id' | 'createdAt' | 'updatedAt'>): Promise<Prompt>;
  getByIdForUser(id: string, userId: string): Promise<Prompt | undefined>;
  getByUser(userId: string, limit?: number, offset?: number): Promise<Prompt[]>;
  updateForUser(id: string, userId: string, updates: Partial<Pick<Prompt, 'name' | 'description' | 'content'>>): Promise<Prompt | null>;
  deleteForUser(id: string, userId: string): Promise<boolean>;
}
