export interface CreateConversationDto {
  workUpdates?: 'inherit' | 'on_request';
  fresh?: boolean;
  delegation?: import('../../../../domain/models/subagents/DelegationSettings.js').DelegationSettings;
  assistantId?: string | null;
  projectId?: string | null;
  userId: string;
  model: string;
  title: string;
  settings?: any;
  instructions?: string;
  source?: string;
  sourceConversationId?: string;
}
