import { LLMSettings } from "../llms/LLMSettings";
import { ToolReference } from "../tools";
import type { HydrationContinuation } from "../users";
import type { DelegationSettings } from '../subagents/DelegationSettings.js';

export type ConversationActivityType =
  | 'user_message'
  | 'assistant_message'
  | 'scheduled_task_message'
  | 'system_message';

export interface BaseConversation {
  workUpdates?: 'inherit' | 'on_request';
  fresh?: boolean;
  delegation?: DelegationSettings;
  id: string;
  title: string;
  createdAt?: Date;
  lastActivityAt?: Date;
  lastActivityType?: ConversationActivityType;
  pinnedAt?: string | null;
  pinRevision?: number;
  messagePagingSupported?: boolean;
  summaryVersion?: number | null;
  lastReadMessageSequence?: number | null;
  latestMessageSequence?: number | null;
  hasUnread?: boolean;
  userId: string;
  model: string;
  settings?: LLMSettings;
  instructions?: string;
  source?: string;
  sourceConversationId?: string;
  assistantId?: string;
  projectId?: string | null;
  tools?: ToolReference[] | null;
}

export interface AssistantConversation extends BaseConversation {
  assistantId: string;
}

export type Conversation = BaseConversation | AssistantConversation;

export interface ListConversationsResponse {
  conversations: Conversation[];
  continuation: HydrationContinuation;
}

export interface ConversationRecallPreference {
  enabled: boolean;
  available: boolean;
}
