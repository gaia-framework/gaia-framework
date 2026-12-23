import type { ConversationPinChange, PinOutcome } from '../../../domain/services/conversations/ConversationPins.js';
import { ConversationParticipantState } from "../../../domain/models/conversation/ConversationParticipantState.js";
import { MarkConversationReadResult } from "../../../domain/ports/repositories/conversations/ConversationParticipantStateRepository.js";

export interface ConversationParticipantStateDao {
  getState(conversationId: string, userId: string): Promise<ConversationParticipantState | null>;
  getStates(conversationIds: string[], userId: string): Promise<Map<string, ConversationParticipantState>>;
  bumpSummaryState(conversationId: string, userId: string): Promise<ConversationParticipantState>;
  bumpSummaryVersion(conversationId: string, userId: string): Promise<number>;
  setConversationPin(change: ConversationPinChange): Promise<PinOutcome>;
  markConversationRead(
    conversationId: string,
    userId: string,
    readThroughSequence: number | null | undefined,
    lastReadAt: Date,
  ): Promise<MarkConversationReadResult>;
  advanceReadCursor(
    conversationId: string,
    userId: string,
    lastReadMessageSequence: number,
    lastReadAt: Date,
  ): Promise<ConversationParticipantState>;
}
