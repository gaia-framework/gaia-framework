export interface ConversationParticipantState {
  conversationId: string;
  userId: string;
  summaryVersion?: number | null;
  lastReadMessageSequence?: number | null;
  lastReadAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}