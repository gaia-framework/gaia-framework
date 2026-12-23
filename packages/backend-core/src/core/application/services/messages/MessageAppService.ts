import type { MessagePage, PageQuery } from '../../../domain/models/messages/MessagePage.js';
import { Message, MessageContentInput } from "../../../domain/models/messages/Message.js";
import { MessageDto } from "../../dtos/messages/responses/MessageDto.js";

export interface MessageAppService {
  saveMessage(message: Message<MessageContentInput>, userId: string): Promise<MessageDto>;
  updateMessageContent(messageId: string, content: MessageContentInput[], userId: string, conversationId?: string | null): Promise<MessageDto | null>;
  deleteMessagesByConversationId(conversationId: string): Promise<void>;
  getPage(conversationId: string, userId: string, input: PageQuery): Promise<MessagePage<MessageDto>>;
  getMessages(conversationId: string, filters?: any, userId?: string): Promise<MessageDto[]>;
}
