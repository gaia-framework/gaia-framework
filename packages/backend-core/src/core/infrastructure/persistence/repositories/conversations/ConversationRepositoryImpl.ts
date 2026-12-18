import { chatPreferences } from '../../../../domain/params/conversations/ChatPreferences.js';
import { inject, injectable } from "inversify";
import { ConversationDao } from "../../dao/ConversationDao.js";
import { Conversation, ConversationActivityType } from "../../../../domain/models/conversation/Conversation.js";
import { ConversationFilterParams } from "../../../../domain/params/conversations/ConversationFilterParams.js";
import CoreTypes from "../../../di/types.js";
import { ConversationRepository } from "../../../../domain/ports/repositories/index.js";

@injectable()
export class ConversationRepositoryImpl implements ConversationRepository {
  constructor(
    @inject(CoreTypes.ConversationDao) private readonly conversationDao: ConversationDao
  ) {}

  async saveConversation(
    conversation: Conversation,
    instructions?: string | null,
  ) {
    return await this.conversationDao.saveConversation(conversation, instructions);
  }

  async deleteConversation(id: string) {
    await this.conversationDao.deleteConversation(id);
  }

  async getConversation(filters: ConversationFilterParams): Promise<Conversation | null> {
    return await this.conversationDao.getConversation(filters);
  }

  async getConversationById(id: string) {
    return await this.conversationDao.getConversationById(id);
  }

  async bindSourceServiceIfUnbound(id: string, serviceUserId: string): Promise<boolean> {
    return this.conversationDao.bindSourceServiceIfUnbound(id, serviceUserId);
  }

  async getConversationsByUser(id: string) {
    return await this.conversationDao.getConversationsByUserId(id);
  }

  async updateConversationActivity(id: string, lastActivityAt: Date, lastActivityType?: ConversationActivityType) {
    await this.conversationDao.updateConversationActivity(id, lastActivityAt, lastActivityType);
  }

  async updateConversation(id: string, title?: string, model?: string, instructions?: string | null, ownerUserId?: string, delegation?: Conversation['delegation'] | null, fresh?: boolean, workUpdates?: 'inherit' | 'on_request') {
    return await this.conversationDao.updateConversation(id, title, model, instructions, ownerUserId, delegation, ...chatPreferences(fresh, workUpdates));
  }
}
