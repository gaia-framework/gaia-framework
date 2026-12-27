import type { DelegationSettings } from '../../../../domain/models/subagents/DelegationSettings.js';

export interface CreateConversationDto {
  workUpdates?: 'inherit' | 'on_request';
  fresh?: boolean;
  delegation?: DelegationSettings;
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
