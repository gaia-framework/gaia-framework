import { inject, injectable } from "inversify";
import { PromptsDao } from "../../dao/PromptsDao.js";
import CoreTypes from "../../../di/types.js";
import { PromptsRepository } from "../../../../domain/ports/repositories/prompts/PromptsRepository.js";
import { Prompt } from "../../../../domain/models/prompts/Prompt.js";

@injectable()
export class PromptRepositoryImpl implements PromptsRepository {
  constructor(
    @inject(CoreTypes.PromptsDao) private readonly promptsDao: PromptsDao
  ) {}

  async create(prompt: Omit<Prompt, 'id' | 'createdAt' | 'updatedAt'>): Promise<Prompt> {
    return this.promptsDao.create(prompt);
  }

  async getByIdForUser(id: string, userId: string): Promise<Prompt | undefined> {
    return this.promptsDao.getByIdForUser(id, userId);
  }

  async getByUser(userId: string, limit?: number, offset?: number): Promise<Prompt[]> {
    return this.promptsDao.getByUser(userId, limit, offset);
  }

  async updateForUser(
    id: string,
    userId: string,
    updates: Partial<Pick<Prompt, 'name' | 'description' | 'content'>>,
  ): Promise<Prompt | null> {
    return this.promptsDao.updateForUser(id, userId, updates);
  }

  async deleteForUser(id: string, userId: string): Promise<boolean> {
    return this.promptsDao.deleteForUser(id, userId);
  }
}
