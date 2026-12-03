import { inject, injectable } from 'inversify';
import { MessageFactory } from '../../factories/messages/MessageFactory.js';
import { Message } from '../../models/messages/Message.js';
import CoreTypes from '../../../infrastructure/di/types.js';
import { ConversationActivityService } from '../conversations/ConversationActivityService.js';
import { ConversationReadStateService } from '../conversations/ConversationReadStateService.js';
import { MessageService } from './MessageService.js';
import { MessageRepository } from '../../ports/repositories/conversations/MessageRepository.js';

@injectable()
export class MessageServiceImpl implements MessageService {
  constructor(
    @inject(CoreTypes.MessageRepository) private readonly messageRepository: MessageRepository,
    @inject(CoreTypes.ConversationActivityService)
    private readonly conversationActivityService: ConversationActivityService,
    @inject(CoreTypes.ConversationReadStateService)
    private readonly conversationReadStateService: ConversationReadStateService,
  ) {
  }

  async saveMessage(message: Message): Promise<Message> {
    const messageToSave = MessageFactory.create(message);
    const savedMessage = await this.messageRepository.save(messageToSave);

    if (savedMessage.role === 'user') {
      await this.conversationReadStateService.recordImplicitReadForConversationOwner(savedMessage, { publishEvent: false });
    }

    await this.conversationActivityService.recordMessageActivity(savedMessage);

    if (savedMessage.role !== 'user') {
      await this.conversationReadStateService.recordImplicitReadForConversationOwner(savedMessage);
    }

    return savedMessage;
  }

  async updateMessageContent(messageId: string, content: Message['content']): Promise<Message | null> {
    return await this.messageRepository.updateContent(messageId, content);
  }

  async deleteMessagesByConversationId(conversationId: string): Promise<void> {
    await this.messageRepository.deleteMessages(conversationId);
  }

  async getMessages(conversationId: string, filters?: any): Promise<Message[]> {
    return await this.messageRepository.getMessages(conversationId, filters);
  }
}