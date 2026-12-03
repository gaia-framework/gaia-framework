import { Message } from "../../models/messages/Message.js";

export interface MessageService {
  saveMessage(message: Message): Promise<Message>;
  updateMessageContent(messageId: string, content: Message['content']): Promise<Message | null>;
  deleteMessagesByConversationId(conversationId: string): Promise<void>;
  getMessages(conversationId: string, filters?: any): Promise<Message[]>;
}