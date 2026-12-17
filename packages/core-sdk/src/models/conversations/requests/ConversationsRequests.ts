import type { DelegationSettings } from '../../subagents/DelegationSettings.js';

export interface CreateConversationParams {
  workUpdates?: 'inherit' | 'on_request';
  fresh?: boolean;
  delegation?: DelegationSettings;
  title: string;
  model: string
  instructions?: string;
  assistantId?: string | null;
  projectId?: string | null;
  source?: string;
  sourceConversationId?: string;
}

export interface UpdateConversationParams {
  workUpdates?: 'inherit' | 'on_request';
  fresh?: boolean;
  /** Omit to preserve the override; null clears it and uses the Assistant default. */
  delegation?: DelegationSettings | null;
  conversationId: string;
  title?: string;
  model?: string;
  instructions?: string | null;
}

export interface MarkConversationReadParams {
  readThroughSequence?: number;
}
