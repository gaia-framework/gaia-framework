import type { VideoUnderstandingOptions, AudioUnderstandingOptions } from '../../models/llms/LLMInfo.js';
import type { VoiceCorrectedToolAnswer, VoiceFirstToolProposal } from '../../models/voice/VoiceFirstToolProposal.js';
import type { ContextScope } from '../../models/projects/ContextScope.js';
import { LLMSettings } from "../../models/llms/LLMSettings.js";
import { Message } from "../../models/messages/Message.js";
import { ToolReference } from "../../models/tools/ToolReference.js";
import type { Conversation } from "../../models/conversation/Conversation.js";
import type { WebRetrievalPolicy } from "../../models/web/WebCapture.js";
import type { ImageEditSelection } from '../../models/images/ImageEditing.js';
import type { RunTraceIdentity } from '../../ports/services/runs/RunTraceContext.js';
import type { ResolvedRunExecutionSettings } from '../../models/runs/RunExecutionSettings.js';

export interface RunExecutionControl {
  /** Delivery fence only. The persisted checkpoint owns the decision. */
  readonly approvalRequestId?: string;
  readonly leaseOwnerId?: string;
  readonly ownerId?: string;
  readonly abortSignal?: AbortSignal;
  shouldContinue(): boolean;
  getStopReason(): string | null;
}

export interface StartRunInput {
  /** A scoped evaluation Run can request approval. Its check owns any match notification. */
  watcherEvaluation?: true;
  readonly audioUnderstanding?: AudioUnderstandingOptions;
  readonly fastMode?: boolean;
  readonly deferAudio?: boolean;
  readonly videoUnderstanding?: VideoUnderstandingOptions;
  readonly imageEditSelection?: ImageEditSelection;
  contextScope?: ContextScope;
  subagentBudgetReservation?: {
    model: string;
    inputTokenCeiling: number;
    inputMicroUnitsPerMillion?: number;
    outputMicroUnitsPerMillion?: number;
    tokenPricingCoversAllUsage?: boolean;
  };
  /** Captured separately so private verifier requests cannot reprice the parent model. */
  webReviewBudgetReservation?: NonNullable<StartRunInput['subagentBudgetReservation']>;
  traceContext?: RunTraceIdentity;
  delegationTools?: ToolReference[];
  subagentCoordination?: true;
  agentTeam?: {
    workflowBound?: boolean;
    version: 1;
    presetId?: string;
    preset?: import('../../models/subagents/AgentTeam.js').TeamPreset;
    limits: import('../../models/subagents/AgentTeam.js').TeamLimits;
  };
  subagentBudget?: true;
  teamClaimCount?: number;
  teamRequestLimit?: number;
  teamLeadRequestReserve?: number;
  execution?: ResolvedRunExecutionSettings;
  workspaceIds?: string[];
  computerId?: string;
  runId: string;
  userId: string;
  conversationId: string;
  conversationSnapshot?: Conversation;
  triggerMessageId: string;
  model: string;
  settings?: LLMSettings;
  tools?: ToolReference[];
  instructions: string;
  memoryContextRange?: import('../../ports/services/RunMemoryContext.js').SavedMemoryContextRange;
  trimmedMessageHistory: Message[];
  firstToolProposal?: VoiceFirstToolProposal;
  providerStreamingEnabled?: boolean | null;
  webRetrievalPolicy?: WebRetrievalPolicy;
  voice?: {
    sessionId: string;
    taskId: string;
    contextRevision: number;
    taskRevision?: number;
    reconcilesRunIds?: string[];
    correctedToolAnswer?: VoiceCorrectedToolAnswer;

  };
  executionControl?: RunExecutionControl;
}

export interface RunCancellationResult {
  runId: string;
  status: "cancelling" | "cancelled";
}

export interface RunEngine {
  startRun(input: StartRunInput): Promise<void>;
  cancelRun(runId: string): Promise<RunCancellationResult>;
  failRunBeforeStart?(runId: string, error: unknown): Promise<void>;
}
