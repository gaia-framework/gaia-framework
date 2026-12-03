import { Message, MessageContentInput } from "../../../domain/models/messages/Message.js";
import { MessageDto } from "../../dtos/messages/responses/MessageDto.js";

export interface MessageAppService {
  saveMessage(message: Message<MessageContentInput>, userId: string): Promise<MessageDto>;
  updateMessageContent(messageId: string, content: MessageContentInput[], userId: string, conversationId?: string | null): Promise<MessageDto | null>;
  deleteMessagesByConversationId(conversationId: string): Promise<void>;
  getMessages(conversationId: string, filters?: any, userId?: string): Promise<MessageDto[]>;
}
