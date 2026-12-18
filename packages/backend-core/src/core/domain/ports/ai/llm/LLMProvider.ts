import type { VideoUnderstandingOptions, AudioUnderstandingOptions } from '../../../models/llms/LLMInfo.js';
import { LLMInfo } from "../../../models/llms/LLMInfo.js";
import { LLMSettings } from "../../../models/llms/LLMSettings.js";
import { ContentItem, LLMInputContentItem, Message, MessageContentInput } from "../../../models/messages/Message.js";
import { ApprovalRequiredEvent, LLMExecutionEvent } from "../../../models/messages/MessageEvent.js";
import { ToolReference } from "../../../models/tools/ToolReference.js";
import { RunApprovalCheckpoint } from "../../../models/runs/RunApproval.js";
import type { ToolExecutionContext } from "../../../models/tools/ToolExecutionContext.js";

export type LLMFinalCandidateDecision =
  | { kind: 'final'; message: Message<MessageContentInput> }
  | { kind: 'continue'; instruction: string };


export interface LLMResponseOptions {
  readonly audioUnderstanding?: AudioUnderstandingOptions;
  readonly fastMode?: boolean;
  readonly videoUnderstanding?: VideoUnderstandingOptions;
  messages: Array<Message<LLMInputContentItem>>;
  runId?: string;
  model: string;
  tools?: ToolReference[] | null;
  instructions?: string | null;
  settings?: LLMSettings | null;
  userId: string;
  conversationId?: string | null;
  toolExecutionContext?: ToolExecutionContext;
  approvalResumeCheckpoint?: RunApprovalCheckpoint | null;
  assistantContentPrefix?: ContentItem[];
  abortSignal?: AbortSignal | null;
  outputFormat?: "json_object";
  /** Provider-constrained JSON output. Runtime authorization and semantic validation remain required. */
  outputSchema?: { readonly name: string; readonly schema: Readonly<Record<string, unknown>> };
  requireCompleteOutput?: boolean;
  /** Internal per-execution terminal policy; never serialized into provider input or Run snapshots. */
  beforeFinalCandidate?: (candidate: Message<MessageContentInput>, remainingToolTurns: number) => Promise<LLMFinalCandidateDecision>;
}

export type LLMResponse = Message<MessageContentInput> | ApprovalRequiredEvent;

/**
 * Interface for large language model (LLM) providers in the Gaia backend.
 *
 * Implementations must support response generation, model listing, and model validation.
 */
export interface LLMProvider {
  /** Unique identifier for the provider. */
  readonly id: string;
  /** Handles proposed calls through Run approval and invokes beforeFirstModelRequest at the first provider request. */
  supportsVoiceFirstTool?(model: string): boolean;

  /** Prefer prompt-supplied schema and local validation for the tool-free voice selector. */
  prefersVoiceDecisionJsonObject?(model: string): boolean;

  /** Generates a response from the LLM using the provided options. */
  getResponse(options: LLMResponseOptions): Promise<LLMResponse>;

  /** Streams response events from the LLM, if supported. */
  getResponseStream?(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent>;

  /** Emits provider lifecycle events for non-streaming responses, if supported. */
  getResponseEvents?(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent>;

  /** Includes durable tool continuations and admission before each further model request. */
  supportsSubagentCoordination?(model: string): boolean;
  /** Required opt-in for physical request accounting, output caps and controlled transport retries. */
  supportsBoundedSubagentExecution?(model: string): boolean;

  /** True only when tools: [] cannot enable provider-native or implicit tools. */
  supportsToolFreeCompletion?(model: string): boolean;

  /** True only when outputSchema is enforced by this provider for the selected model. */
  supportsStructuredOutput?(model: string): boolean;

  /** True only when every supported completion path awaits beforeFinalCandidate before completing. */
  supportsFinalCandidatePolicy?(model: string): boolean;

  /** Whether this model can safely consume media from earlier Assistant turns. */
  supportsAssistantMediaContext?(model: string): boolean;

  /** Native image conversation: image requests must not be redirected to editing tools. */
  supportsConversationalImageEditing?(model: string): boolean;

  /** Lists available models supported by the provider. */
  getModels(): Promise<Array<LLMInfo>>;

  /** Loads execution limits and settings for a single catalog-confirmed model. */
  getModelDetails?(model: string): Promise<Pick<LLMInfo, "maxContextLength" | "maxOutputTokens" | "defaultSettings" | "supportedReasoningEfforts">>;

  /** Optional local admission estimate for a qualified ID with no catalog or configured window. */
  estimateContextWindow?(model: string): number | undefined;

  /** Validates whether the given model identifier is supported. */
  isValidModel(model: string): Promise<boolean>;

  /** Optional provider-owned validation before a Run stores input or starts execution. */
  validateSettings?(model: string, settings?: LLMSettings | null): void | Promise<void>;
  /** Resolve provider defaults and output requirements before a physical request is reserved. */
  resolveRequestSettings?(model: string, settings?: LLMSettings | null): LLMSettings | null | undefined;
}
