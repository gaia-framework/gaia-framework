export interface ConversationRecallPreferenceResponse {
  readonly enabled: boolean;
  readonly available: boolean;
}

export interface ConversationRecallPreferenceAppService {
  get(userId: string): Promise<ConversationRecallPreferenceResponse>;
  update(userId: string, enabled: boolean): Promise<ConversationRecallPreferenceResponse>;
  isEnabled(userId: string): Promise<boolean>;
}

