import { LLMSettings } from "../../models/llms/LLMSettings.js";
import { ToolReference } from "../../models/tools/ToolReference.js";

export interface CreateConversationParams {
  id?: string;
  workUpdates?: 'inherit' | 'on_request';
  fresh?: boolean;
  delegation?: import('../../models/subagents/DelegationSettings.js').DelegationSettings;
  title: string;
  userId: string;
  model: string;
  assistantId?: string;
  projectId?: string | null;
  instructions?: string | null;
  externalConversationId?: string;
  settings?: LLMSettings;
  tools?: ToolReference[] | null;
  source?: string;
  sourceConversationId?: string;
  sourceServiceUserId?: string | null;
}
