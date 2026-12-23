import type { MessagePage, PageQuery } from '../../../domain/models/messages/MessagePage.js';
import { projectMessageContentForDelivery } from '../../../domain/services/messages/MessageContentDeliveryProjection.js';
import { inject, injectable } from "inversify";
import { MessageService } from "../../../domain/services/messages/MessageService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { MessageDto } from "../../dtos/messages/index.js";
import { MessageMapper } from "../../mappers/index.js";
import { MessageAppService } from "./MessageAppService.js";
import { Message, MessageContentInput } from "../../../domain/models/messages/Message.js";
import type { ContentMediaService } from "../../../domain/ports/services/media/ContentMediaService.js";
import type { ConversationContextService } from "../../../domain/services/chat/ConversationContextService.js";
import { MessageFactory } from "../../../domain/factories/messages/MessageFactory.js";
import type { ConversationService } from '../../../domain/services/conversations/ConversationService.js';
import type { MessageRepository } from '../../../domain/ports/repositories/conversations/MessageRepository.js';
import { AppError } from '../../../../shared/types/errorTypes.js';

@injectable()
export class MessageAppServiceImpl implements MessageAppService {
  constructor(
    @inject(CoreTypes.MessageService) private readonly messageService: MessageService,
    @inject(CoreTypes.ContentMediaService) private readonly contentMediaService: ContentMediaService,
    @inject(CoreTypes.ConversationContextService) private readonly conversationContextService: ConversationContextService,
    @inject(CoreTypes.ConversationService) private readonly conversations: ConversationService,
    @inject(CoreTypes.MessageRepository) private readonly messages: MessageRepository,
  ) {}

  async saveMessage(message: Message<MessageContentInput>, userId: string): Promise<MessageDto> {
    await this.requireMutable(message.conversationId, userId);
    const messageToStore = MessageFactory.create(message);
    const contentToSave = await this.contentMediaService.storeContentMedia(messageToStore.content, {
      userId,
      conversationId: messageToStore.conversationId,
      messageId: messageToStore.id,
      scope: "messages",
    });

    const savedMessage = await this.messageService.saveMessage({
      ...messageToStore,
      content: contentToSave
    });

    if (messageToStore.conversationId) {
      await this.conversationContextService.invalidate(userId, messageToStore.conversationId);
    }

    const dtoContent = await this.contentMediaService.resolveContentMedia(projectMessageContentForDelivery(savedMessage.content), "delivery", userId);

    return MessageMapper.toDto({ ...savedMessage, content: dtoContent });
  }

  async updateMessageContent(
    messageId: string,
    content: MessageContentInput[],
    userId: string,
    conversationId?: string | null,
  ): Promise<MessageDto | null> {
    const current = await this.messages.getMessage(messageId);
    if (!current) return null;
    await this.requireMutable(current.conversationId, userId);
    conversationId = current.conversationId;
    const contentToSave = await this.contentMediaService.storeContentMedia(content, {
      userId,
      conversationId,
      messageId,
      scope: "messages",
    });
    const updatedMessage = await this.messageService.updateMessageContent(messageId, contentToSave);
    if (updatedMessage?.conversationId) {
      await this.conversationContextService.invalidate(userId, updatedMessage.conversationId);
    }
    return updatedMessage
      ? MessageMapper.toDto({ ...updatedMessage, content: await this.contentMediaService.resolveContentMedia(projectMessageContentForDelivery(updatedMessage.content), "delivery", userId) })
      : null;
  }

  async deleteMessagesByConversationId(conversationId: string): Promise<void> {
    await this.requireMutable(conversationId);
    await this.messageService.deleteMessagesByConversationId(conversationId);
  }

  private async requireMutable(conversationId?: string | null, userId?: string): Promise<void> {
    if (!conversationId) return;
    const conversation = await this.conversations.getConversationById(conversationId);
    if (!conversation || (userId && conversation.userId !== userId)) throw new AppError(404, 'Conversation not found');
    if (conversation.purpose === 'subagent') {
      throw new AppError(409, 'Use the Subagents API to manage this Conversation.', { code: 'subagent_conversation_managed' });
    }
  }

  async getPage(conversationId: string, userId: string, input: PageQuery): Promise<MessagePage<MessageDto>> {
    const page = await this.messages.getPage(conversationId, userId, input);
    // Limit concurrent media lookups even when the reader asks for a full page.
    const messages: MessageDto[] = [];
    const batchSize = 8;
    for (let offset = 0; offset < page.messages.length; offset += batchSize) {
      messages.push(...await this.deliver(page.messages.slice(offset, offset + batchSize), userId));
    }
    return { ...page, messages };
  }

  async getMessages(conversationId: string, filters?: any, userId?: string): Promise<MessageDto[]> {
    const messages = await this.messageService.getMessages(conversationId, filters);

    return this.deliver(messages, userId);
  }

  private async deliver(messages: Message[], userId?: string) {
    return Promise.all(messages.map(async message => MessageMapper.toDto({
      ...message,
      content: await this.contentMediaService.resolveContentMedia(projectMessageContentForDelivery(message.content), "delivery", userId),
    })));
  }

}
