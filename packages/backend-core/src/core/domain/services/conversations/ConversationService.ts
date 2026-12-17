import { Conversation } from "../../models/conversation/Conversation.js";
import { ConversationFilterParams } from "../../params/conversations/ConversationFilterParams.js";

export interface ConversationService {
  saveConversation(conversation: any): Promise<any>;
  deleteConversation(id: string): Promise<any>;
  getConversation(filters: ConversationFilterParams): Promise<Conversation | null>;
  getConversationById(id: string): Promise<Conversation>;
  getConversationsByUser(id: string): Promise<any[]>;
  updateConversation(id: string, title?: string, model?: string, instructions?: string | null, ownerUserId?: string, delegation?: Conversation['delegation'] | null, fresh?: boolean, workUpdates?: 'inherit' | 'on_request'): Promise<Conversation>;
  getModelForConversation(conversationId: string): Promise<string>;
}
