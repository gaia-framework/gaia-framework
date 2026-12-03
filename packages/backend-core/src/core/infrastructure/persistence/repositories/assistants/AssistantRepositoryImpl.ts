import { inject, injectable } from "inversify";
import { AssistantDao } from "../../dao/AssistantDao.js";
import { Assistant } from "../../../../domain/models/assistants/Assistant.js";
import CoreTypes from "../../../di/types.js";
import AssistantRepository from "../../../../domain/ports/repositories/assistants/AssistantRepository.js";

@injectable()
export class AssistantRepositoryImpl implements AssistantRepository {
  constructor(
    @inject(CoreTypes.AssistantDao) private readonly assistantDao: AssistantDao
  ) {
  }

  async saveAssistant(assistant: Assistant, instructions?: string): Promise<Assistant> {
    return await this.assistantDao.saveAssistant(assistant, instructions);
  }
  
  async getAssistantForUser(id: string, userId: string): Promise<Assistant | null> {
    return await this.assistantDao.getAssistantForUser(id, userId);
  }
  
  async deleteAssistant(id: string, userId: string): Promise<boolean> {
    return await this.assistantDao.deleteAssistant(id, userId);
  }

  async listAssistantsForUser(userId: string): Promise<Assistant[]> {
    return await this.assistantDao.listAssistantsForUser(userId);
  }
}
