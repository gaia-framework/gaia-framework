import { Prompt } from "../../../domain/models/prompts/Prompt.js";

export interface PromptsAppService {
  createPrompt(prompt: Omit<Prompt, 'id' | 'createdAt' | 'updatedAt'>): Promise<Prompt>;
  getPromptById(id: string, userId: string): Promise<Prompt | undefined>;
  getUserPrompts(userId: string, limit?: number, offset?: number): Promise<Prompt[]>;
  updatePrompt(id: string, userId: string, updates: Partial<Pick<Prompt, 'name' | 'description' | 'content'>>): Promise<Prompt | null>;
  deletePrompt(id: string, userId: string): Promise<boolean>;
  generatePromptText(promptId: string, userId: string, variables?: { [key: string]: string }): Promise<string>;
}
