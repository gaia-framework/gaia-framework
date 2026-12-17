import type { VoiceCorrectedToolAnswer, VoiceFirstToolProposal } from '../voice/VoiceFirstToolProposal.js';
import type { ContextScope } from '../projects/ContextScope.js';
import type { ResolvedRunExecutionSettings } from '../runs/RunExecutionSettings.js';
import type { RunExecutionSession } from '../../services/runs/RunExecutionSession.js';
import type { ImageEditSelection } from '../images/ImageEditing.js';
import type { ModelRequestUsage } from '../runs/ModelRequestUsage.js';

/** String entries describe revisioned receipts. Answer entries describe a projection of the completed invocation. */
export type VoiceResultCoverage = Readonly<Record<string, string | { readonly answer: string }>>;

export interface ToolWorkingContext {
  /**
   * Persisted canonical messages represented in the model's bounded context
   * for this invocation.
   */
  readonly messageIds: readonly string[];
}

export interface ToolExecutionContext {
  readonly imageEditSelection?: ImageEditSelection;
  readonly contextScope?: ContextScope;
  /** Images on the triggering user message, before provider projection or continuation. */
  readonly triggerImageIds?: readonly string[];
  readonly triggerAudioIds?: readonly string[];
  readonly triggerVideoIds?: readonly string[];
  /** An explicit ID must not bypass the user's selection of a partial recording. */
  readonly rangeRestrictedMediaIds?: readonly string[];
  readonly selectedFunctionNames?: readonly string[];

  readonly subagentCoordination?: true;
  readonly subagentBudget?: true;
  /** Deferred first reservation when a tool or approval checkpoint may precede the model request. */
  readonly beforeFirstModelRequest?: () => Promise<void>;
  /** Transient durable budget admission before another model request. Never persisted. */
  readonly beforeModelContinuation?: () => Promise<void>;
  /** Settle the current physical request before admitting its continuation. Never persisted. */
  readonly onModelUsage?: (usage: ModelRequestUsage) => Promise<void>;
  /** Independent reservation for an auxiliary physical request, such as context compaction. */
  readonly reserveAdditionalModelRequest?: (maxTokens?: number) => Promise<(usage: ModelRequestUsage) => Promise<void>>;
  readonly execution?: ResolvedRunExecutionSettings;
  readonly executionSession?: RunExecutionSession;
  /** Set only by the durable checkpoint coordinator after an atomic claim. */
  readonly checkpointClaimId?: string;
  /** Opaque in-process custody of a genuinely new durable workspace command claim. */
  readonly workspaceGuiFreshClaim?: object;
  readonly firstToolProposal?: VoiceFirstToolProposal;
  /** Registered receipt coverage for functions available to the ordinary voice Run. */
  readonly ordinaryVoiceReceiptFunctions?: VoiceResultCoverage;
  /** Output eligibility only. This proposal can never start a call. */
  readonly voiceAnswerOnResume?: VoiceFirstToolProposal | VoiceCorrectedToolAnswer;
  readonly voiceTaskCoordination?: true;
  readonly userId: string;
  /** Server-issued operation ID for an exact tool step admitted by Workflows. */
  readonly workflowOperationId?: string;
  readonly runId?: string;
  /** Trusted durable lease identity for this execution; never a tool argument. */
  readonly leaseOwnerId?: string;
  /** Stable provider identity for one concrete tool call. */
  readonly invocation?: {
    readonly providerToolCallId: string;
    readonly functionName: string;
    /** Canonical server-issued invocation identity, never a model argument. */
    readonly toolInvocationId?: string;
  };
  /** Transient execution control. This value must never be persisted. */
  readonly abortSignal?: AbortSignal;
  /** Transient authority supplied by common admission; rechecked just before dispatch. */
  readonly authorizeDispatch?: (grantIdentity?: string) => Promise<void>;
  readonly conversation?: {
    readonly id: string;
    readonly workingContext?: ToolWorkingContext;
  };
}

