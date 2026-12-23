import type { VoiceCorrectedToolAnswer, VoiceFirstToolProposal } from '../../../domain/models/voice/VoiceFirstToolProposal.js';
import type { ReasoningEffort } from '../../../domain/models/llms/LLMSettings.js';
import type { ToolReference } from '../../../domain/models/tools/ToolReference.js';

/** Internal admission only. The public Runs endpoint cannot choose persisted trigger or Run identities. */
export interface CreateVoiceRunRequest {
  /** Pinned client review capability from the owning Live session. */
  supportsSubagents?: boolean;
  supportsAgentTeams?: boolean;
  /** Trusted model pinned in the owning Live session, never supplied by a public Run request. */
  model?: string;
  reasoningEffort?: ReasoningEffort;

  caption?: VoiceFirstToolProposal['caption'];
  firstToolProposal?: VoiceFirstToolProposal;
  correctedToolAnswer?: VoiceCorrectedToolAnswer;
  acceptedInput?: string;
  /** Verbatim, selected evidence for a rewritten voice request. */
  reviewedUtterances?: string[];
  /** Authorized media captured by the durable Live request, independent of the original caption. */
  requestMediaIds?: string[];
  runId: string;
  userId: string;
  conversationId: string;
  triggerMessageId: string;
  sessionId: string;
  taskId: string;
  contextRevision: number;
  taskRevision?: number;
  reconcilesRunIds?: string[];
  tools?: ToolReference[];
}
