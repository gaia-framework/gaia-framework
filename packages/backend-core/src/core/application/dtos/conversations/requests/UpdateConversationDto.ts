import type { DelegationSettings } from '../../../../domain/models/subagents/DelegationSettings.js';

export interface UpdateConversationDto {
  workUpdates?: 'inherit' | 'on_request';
  fresh?: boolean;
  delegation?: DelegationSettings | null;
  title?: string;
  instructions?: string | null;
  model?: string;
}
