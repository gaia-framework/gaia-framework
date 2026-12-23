import { Conversation } from "../../../domain/models/conversation/Conversation.js";
import { CreateConversationDto } from "../../dtos/conversations/requests/CreateConversationDto.js";
import { ConversationDto } from "../../dtos/conversations/responses/ConversationDto.js";
import type { BotExternalIdentityProvider } from '../../../../shared/types/BotServiceAuthority.js';

export interface ConversationCreationAuthority {
  /** Stable database identity for a server-admitted conversation. */
  conversationId?: string;
  sourceServiceUserId?: string;
  sourceExternalProvider?: BotExternalIdentityProvider;
}

export interface InternalConversationRoute {
  userId: string;
  model: string;
  source?: string;
  sourceConversationId?: string;
  sourceServiceUserId?: string | null;
}

export interface ConversationAppService {
  createConversation(
    dto: CreateConversationDto,
    clientMutationId?: string,
    authority?: ConversationCreationAuthority,
  ): Promise<any>;
  getInternalConversationRoute(conversationId: string): Promise<InternalConversationRoute>;
  deleteConversation(id: string, userId: string): Promise<void>;
  getConversationsByUserId(userId: string): Promise<ConversationDto[]>;
  getConversationById(conversationId: string, userId?: string): Promise<ConversationDto>;
  setPin(id: string, userId: string, pinned: boolean, revision: number, mutationId?: string): Promise<ConversationDto>;
  markConversationRead(conversationId: string, userId: string, readThroughSequence?: number): Promise<{ conversationId: string; lastReadMessageSequence: number | null } | null>;
  updateConversation(
    conversationId: string,
    title?: string,
    instructions?: string | null,
    model?: string,
    userId?: string,
    delegation?: Conversation['delegation'] | null,
    fresh?: boolean,
    workUpdates?: 'inherit' | 'on_request',
  ): Promise<void>;
  updateConversationModel(conversationId: string, model: string, userId?: string): Promise<void>;
  getConversation(filters: {
    userId: string,
    id?: string,
    source?: string,
    sourceConversationId?: string
  }): Promise<Conversation | null>;
  clearConversationContext(userId: string, conversationId: string): Promise<void>;
}
