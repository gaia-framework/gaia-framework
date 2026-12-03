import { ConversationParticipantState } from "../../models/conversation/ConversationParticipantState.js";
import { Conversation } from "../../models/conversation/Conversation.js";
import { Message } from "../../models/messages/Message.js";

export interface ConversationReadStateService {
  markConversationRead(
    conversationId: string,
    userId: string,
    readThroughSequence?: number | null,
    readAt?: Date,
    conversation?: Conversation,
  ): Promise<ConversationParticipantState | null>;

  recordImplicitReadForConversationOwner(
    message: Message,
    options?: { publishEvent?: boolean; ownerUserId?: string },
  ): Promise<void>;

  getConversationReadState(
    conversationId: string,
    userId: string,
  ): Promise<ConversationParticipantState | null>;

  getConversationReadStates(
    conversationIds: string[],
    userId: string,
  ): Promise<Map<string, ConversationParticipantState>>;
}