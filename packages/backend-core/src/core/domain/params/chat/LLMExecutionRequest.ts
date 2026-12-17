import type { VideoUnderstandingOptions, AudioUnderstandingOptions } from '../../models/llms/LLMInfo.js';
import type { VoiceCorrectedToolAnswer, VoiceFirstToolProposal } from '../../models/voice/VoiceFirstToolProposal.js';
import type { ContextScope } from '../../models/projects/ContextScope.js';
import { LLMSettings } from "../../models/llms/LLMSettings.js";
import { ContentItem, LLMInputContentItem, Message } from "../../models/messages/Message.js";
import { ToolReference } from "../../models/tools/ToolReference.js";
import { RunApprovalCheckpoint } from "../../models/runs/RunApproval.js";
import type { ResolvedRunExecutionSettings } from '../../models/runs/RunExecutionSettings.js';
import type { RunExecutionSession } from '../../services/runs/RunExecutionSession.js';

import type { ImageEditSelection } from '../../models/images/ImageEditing.js';

export interface LLMExecutionRequest {
  readonly audioUnderstanding?: AudioUnderstandingOptions;
  readonly fastMode?: boolean;
  readonly videoUnderstanding?: VideoUnderstandingOptions;
  readonly imageEditSelection?: ImageEditSelection;
  contextScope?: ContextScope;
  subagentCoordination?: true;
  subagentBudget?: true;
  execution?: ResolvedRunExecutionSettings;
  executionSession?: RunExecutionSession;
  firstToolProposal?: VoiceFirstToolProposal;
  correctedToolAnswer?: VoiceCorrectedToolAnswer;
  voiceTaskCoordination?: true;
  messages: Message<LLMInputContentItem>[];
  /** Canonical image IDs attached to the message that started this Run. */
  triggerImageIds?: readonly string[];
  triggerAudioIds?: readonly string[];
  triggerVideoIds?: readonly string[];
  rangeRestrictedMediaIds?: readonly string[];
  runId?: string;
  leaseOwnerId?: string;
  userId: string;
  conversationId?: string | null;
  model: string;
  tools?: ToolReference[] | null;
  instructions?: string | null;
  settings?: LLMSettings | null;
  providerStreamingEnabled?: boolean | null;
  approvalResumeCheckpoint?: RunApprovalCheckpoint | null;
  assistantContentPrefix?: ContentItem[];
  abortSignal?: AbortSignal | null;
}
