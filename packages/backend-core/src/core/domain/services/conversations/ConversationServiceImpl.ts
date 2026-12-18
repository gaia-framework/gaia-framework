import { chatPreferences } from '../../params/conversations/ChatPreferences.js';
import { inject, injectable } from "inversify";
import { ConversationFactory } from "../../factories/conversations/ConversationFactory.js";
import { Conversation } from "../../models/conversation/Conversation.js";
import { LoggerService } from "../../ports/services/LoggerService.js";
import { v4 as uuidv4 } from "uuid";
import { ConversationFilterParams } from "../../params/conversations/ConversationFilterParams.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { CreateConversationParams } from "../../params/conversations/CreateConversationParams.js";
import { ConversationService } from "./ConversationService.js";
import { ConversationRepository, MessageRepository } from "../../ports/repositories/index.js";

@injectable()
export class ConversationServiceImpl implements ConversationService {
  constructor(
    @inject(CoreTypes.MessageRepository) private readonly messageRepository: MessageRepository,
    @inject(CoreTypes.ConversationRepository) private readonly conversationRepository: ConversationRepository,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService
  ) {
  }

  async saveConversation(params: CreateConversationParams): Promise<Conversation> {
    const startedAt = Date.now();
    this.loggerService.info(`Creating convo with settings: ${JSON.stringify(params.settings)}`)
    const conversation = ConversationFactory.create({
      id: params.id ?? uuidv4(),
      title: params.title,
      projectId: params.projectId,
      ...(params.workUpdates !== undefined && { workUpdates: params.workUpdates }),
      fresh: params.fresh,
      delegation: params.delegation,
      userId: params.userId,
      model: params.model,
      settings: params.settings,
      source: params.source,
      sourceConversationId: params.sourceConversationId,
      sourceServiceUserId: params.sourceServiceUserId,
      ...(params.assistantId && { assistantId: params.assistantId }),
    });

    const savedConversation = await this.conversationRepository.saveConversation(
      conversation,
      params.instructions,
    );
    this.loggerService.info('[ConversationServiceImpl] saveConversation completed', {
      conversationId: savedConversation.id,
      userId: savedConversation.userId,
      assistantId: savedConversation.assistantId ?? null,
      durationMs: Date.now() - startedAt,
    });
    return savedConversation;
  }

  async deleteConversation(id: string): Promise<void> {
    try {
      await this.messageRepository.deleteMessages(id);
      await this.conversationRepository.deleteConversation(id);

      this.loggerService.info(`Deleted conversation with ID: ${id}`)
    } catch (error) {
      this.loggerService.error(`Error deleting conversation: ${error}`);
      throw error;
    }
  }

  async getConversation(filters: ConversationFilterParams): Promise<Conversation | null> {
    return await this.conversationRepository.getConversation(filters);
  }

  async getConversationById(conversationId: string): Promise<Conversation> {
    return await this.conversationRepository.getConversationById(conversationId);
  }

  async getModelForConversation(conversationId: string): Promise<string> {
    try {
      const conversation = await this.getConversationById(conversationId);
      return conversation.model
    }
    catch (err) {
      throw new Error(`Error getting model for conversation: ${err}`, { cause: err });
    }
  }

  async getConversationsByUser(id: string): Promise<Conversation[]> {
    return await this.conversationRepository.getConversationsByUser(id);
  }

  async updateConversation(id: string, title?: string, model?: string, instructions?: string | null, ownerUserId?: string, delegation?: Conversation['delegation'] | null, fresh?: boolean, workUpdates?: 'inherit' | 'on_request'): Promise<Conversation> {
    return await this.conversationRepository.updateConversation(id, title, model, instructions, ownerUserId, delegation, ...chatPreferences(fresh, workUpdates));
  }
}
