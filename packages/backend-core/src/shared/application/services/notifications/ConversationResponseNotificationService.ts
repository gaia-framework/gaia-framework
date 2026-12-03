export interface ConversationResponseNotificationContentItem {
  type: string;
  text?: string;
}

export interface ConversationResponseNotificationInput {
  userId: string;
  conversationId: string;
  messageId?: string | null;
  content: ConversationResponseNotificationContentItem[];
}

export interface ConversationResponseNotificationService {
  notifyCompletedResponse(input: ConversationResponseNotificationInput): Promise<void>;
}