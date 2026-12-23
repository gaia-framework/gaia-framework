import type { MessagePage, PageQuery } from '../../../../domain/models/messages/MessagePage.js';
import { inject, injectable } from "inversify";
import { MessageDao } from "../../dao/MessageDao.js";
import { Message } from "../../../../domain/models/messages/Message.js";
import CoreTypes from "../../../di/types.js";
import { MessageRepository } from "../../../../domain/ports/repositories/conversations/MessageRepository.js";
import type { RunExecutionAuthority } from '../../../../domain/models/runs/RunExecutionSettings.js';

@injectable()
export class MessageRepositoryImpl implements MessageRepository {
  constructor(
    @inject(CoreTypes.MessageDao) private readonly messageDao: MessageDao
  ) {
  }

  async save(message: Message, authority?: RunExecutionAuthority): Promise<Message> {
    return authority ? this.messageDao.save(message, authority) : this.messageDao.save(message);
  }

  async updateContent(messageId: string, content: Message['content']): Promise<Message | null> {
    return await this.messageDao.updateContent(messageId, content);
  }

  async deleteMessages(conversationId: string): Promise<void> {
    await this.messageDao.deleteMessages(conversationId);
  }

  getPage(conversationId: string, userId: string, input: PageQuery): Promise<MessagePage> {
    return this.messageDao.getPage(conversationId, userId, input);
  }

  async getMessages(conversationId: string, filters?: any): Promise<Message[]> {
    return await this.messageDao.getMessages(conversationId, filters);
  }

  async getPlainTextHistory(conversationId: string, accept: (message: Message) => boolean): Promise<Message[] | undefined> {
    return this.messageDao.getPlainTextHistory?.(conversationId, accept);
  }

  async getLatestSequence(conversationId: string): Promise<number | null> {
    return await this.messageDao.getLatestSequence(conversationId);
  }

  async getLatestSequences(conversationIds: string[]): Promise<Map<string, number>> {
    return await this.messageDao.getLatestSequences(conversationIds);
  }

  async getMessage(messageId: string): Promise<Message | null> {
    return await this.messageDao.getMessage(messageId);
  }
}
