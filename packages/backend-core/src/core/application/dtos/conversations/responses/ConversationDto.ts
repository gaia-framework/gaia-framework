import type { DelegationSettings } from '../../../../domain/models/subagents/DelegationSettings.js';
import { LLMSettingsDto } from "../../llms/LLMSettingsDto.js";
import { ToolReference } from "../../../../domain/models/tools/ToolReference.js";
import { ConversationActivityType } from "../../../../domain/models/conversation/Conversation.js";

export interface BaseConversationDto {
  workUpdates?: 'inherit' | 'on_request';
  fresh?: boolean;
  delegation?: DelegationSettings;
  id?: string;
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
  settings?: LLMSettingsDto;
  instructions?: string;
  assistantId?: string;
  projectId?: string | null;
  tools?: ToolReference[] | null;
  source?: string;
  sourceConversationId?: string;
}

export type ConversationDto = BaseConversationDto;
