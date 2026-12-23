export interface ConversationParticipantState {
  pinnedAt?: Date | string | number | null;
  pinRevision?: number;
  conversationId: string;
  userId: string;
  summaryVersion?: number | null;
  lastReadMessageSequence?: number | null;
  lastReadAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}
