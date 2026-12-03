import { MessageContentInput } from "../../../domain/models/messages/Message.js";
import { ToolReference } from "../../../domain/models/tools/ToolReference.js";
import { LLMSettings } from "../../../domain/models/llms/LLMSettings.js";
import { PromptDto } from "../prompts/PromptDto.js";
import type { RunExecutionSettings } from '../../../domain/models/runs/RunExecutionSettings.js';

export interface CreateRunRequestDto {
  userId: string;
  conversationId: string;
  content: MessageContentInput[];
  instructions?: string | null;
  tools?: ToolReference[] | null;
  model?: string;
  settings?: LLMSettings | null;
  execution?: RunExecutionSettings;
  workspaceIds?: string[];
  computerId?: string;
  prompt?: PromptDto | null;
  providerStreamingEnabled?: boolean | null;
  stream?: boolean | null;
  origin?: "interactive" | "schedule" | "device_rule";
  deviceEventWatcherId?: string;
  deviceEventId?: string;
}
