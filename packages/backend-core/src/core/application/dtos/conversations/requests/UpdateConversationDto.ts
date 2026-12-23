export interface UpdateConversationDto {
  workUpdates?: 'inherit' | 'on_request';
  fresh?: boolean;
  delegation?: import('../../../../domain/models/subagents/DelegationSettings.js').DelegationSettings | null;
  title?: string;
  instructions?: string | null;
  model?: string;
}
