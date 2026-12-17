import type { DelegationSettings } from '../subagents/DelegationSettings.js';
import { LLMSettings } from "../llms/LLMSettings.js";
import { ToolReference } from "../tools/ToolReference.js";

export type ConversationActivityType =
  | 'user_message'
  | 'assistant_message'
  | 'scheduled_task_message'
  | 'system_message';

export interface Conversation {
  purpose?: 'chat' | 'subagent';
  workUpdates?: 'inherit' | 'on_request';
  fresh?: boolean;
  delegation?: DelegationSettings;
  id?: string;
  title: string;
  createdAt?: Date;
  lastActivityAt?: Date;
  lastActivityType?: ConversationActivityType;
  summaryVersion?: number | null;
  lastReadMessageSequence?: number | null;
  latestMessageSequence?: number | null;
  hasUnread?: boolean;
  userId: string;
  model: string;
  settings?: LLMSettings;
  source?: string;
  sourceConversationId?: string;
  sourceServiceUserId?: string | null;
  assistantId?: string;
  projectId?: string | null;
  instructionsId?: string | null;
  instructions?: string;
  tools?: ToolReference[] | null;
}
