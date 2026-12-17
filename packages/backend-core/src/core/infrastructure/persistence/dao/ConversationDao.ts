import { Conversation, ConversationActivityType } from "../../../domain/models/conversation/Conversation.js";
import { ConversationFilterParams } from "../../../domain/params/conversations/ConversationFilterParams.js";

export interface ConversationDao {
  saveConversation(
    conversationData: Conversation,
    instructions?: string | null,
  ): Promise<Conversation>;
  deleteConversation(id: string): Promise<void>;
  getConversation(filters: ConversationFilterParams): Promise<Conversation | null>;
  getConversationById(id: string): Promise<Conversation>;
  bindSourceServiceIfUnbound(id: string, serviceUserId: string): Promise<boolean>;
  getConversationsByUserId(userId: string): Promise<Conversation[]>;
  updateConversationActivity(id: string, lastActivityAt: Date, lastActivityType?: ConversationActivityType): Promise<void>;
  updateConversation(
    id: string,
    title?: string,
    model?: string,
    instructions?: string | null,
    ownerUserId?: string,
    delegation?: Conversation['delegation'] | null,
    fresh?: boolean,
    workUpdates?: 'inherit' | 'on_request',
  ): Promise<Conversation>;
}
