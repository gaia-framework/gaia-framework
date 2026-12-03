import type { ConversationRecallPreference } from "../../../models/conversation-recall/ConversationRecall.js";

export interface ConversationRecallPreferenceRepository {
  get(userId: string): Promise<ConversationRecallPreference | null>;
  set(userId: string, enabled: boolean): Promise<ConversationRecallPreference>;
  hasEnabledParticipant(conversationId: string, defaultEnabled: boolean): Promise<boolean>;
  markAccessibleConversationsDirty(userId: string, limit: number): Promise<number>;
}

