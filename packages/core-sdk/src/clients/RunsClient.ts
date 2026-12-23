import type { MessageRecord, MessageContentInput, MessageContentItem } from "../models/messages/Message.js";
import type { LLMSettings } from "../models/llms/LLMSettings.js";
import type { ToolReference } from "../models/tools/ToolReference.js";
import { createApiClientError } from "./AuthClient.js";
import type { VoiceCompanionActivity, VoiceCompanionDirection, VoiceCompanionDirectionRequest } from '../voice/VoiceCompanion.js';

/** Presentation only. The server resolves any text from the owned Run, never a client transcript. */
export type RunCompanionDirectionRequest = Pick<VoiceCompanionDirectionRequest, 'previous' | 'recent' | 'style'> & (
  | { activity: VoiceCompanionActivity; dialogue?: never; personalize?: never }
  | { dialogue: true; personalize?: boolean; activity?: never }
);

export type RunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export type RunStatusDetail = "queued_backpressure" | "queued_subagent" | "waiting_for_subagents" | "cancelling" | "waiting_for_approval" | "waiting_for_voice_context" | "waiting_for_recovery" | "waiting_for_workspace" | "waiting_for_budget";

export type RunApprovalJsonValue =
  | string
  | number
  | boolean
  | null
  | RunApprovalJsonValue[]
  | { [key: string]: RunApprovalJsonValue };

export interface PendingRunApproval {
  approvalRequestId: string;
  checkpointId: string;
  summary: string;
  status: "pending" | "approved" | "rejected" | "expired";
  createdAt: string;
  gatedToolCalls: Array<{
    providerCallId: string;
    toolName: string;
    toolArgumentsHash?: string;
    summary: string;
    approvalCategory?: string;
    displayArguments?: {
      value: RunApprovalJsonValue;
      redactions: Array<{
        path: string;
        reason: "tool_display_policy" | "secret_field" | "secret_url_param";
      }>;
      collapsed: Array<{
        path: string;
        label?: string;
        reason: "tool_display_policy";
      }>;
    };
    requestedPayloadPreview?: RunApprovalJsonValue;
  }>;
  completedToolCalls?: Array<{
    providerCallId: string;
    toolName: string;
    executionStatus: "succeeded" | "failed" | "skipped";
    displayArguments?: {
      value: RunApprovalJsonValue;
      redactions: Array<{
        path: string;
        reason: "tool_display_policy" | "secret_field" | "secret_url_param";
      }>;
      collapsed: Array<{
        path: string;
        label?: string;
        reason: "tool_display_policy";
      }>;
    };
    requestedPayloadPreview?: RunApprovalJsonValue;
    outputPreview?: RunApprovalJsonValue;
    errorPreview?: RunApprovalJsonValue;
  }>;
}

export interface RunDto {
  origin?: 'interactive' | 'schedule' | 'device_rule' | 'watcher' | 'workflow' | null;
  workflowRunId?: string | null;
  workflowStepId?: string | null;
  workflowOperationId?: string | null;
  watcherId?: string | null;
  watcherCheckId?: string | null;
  /** Project at admission, preserved after later moves or deletion. */
  projectId?: string | null;
  id: string;
  conversationId: string;
  parentRunId?: string | null;
  rootRunId?: string | null;
  subagentId?: string | null;
  triggerMessageId?: string | null;
  userId?: string;
  status: RunStatus;
  statusDetail?: RunStatusDetail | string | null;
  phase?: string | null;
  engineType?: string | null;
  engineExecutionId?: string | null;
  resultMessageId?: string | null;
  errorMessage?: string | null;
  errorCode?: string | null;
  errorRetryable?: boolean | null;
  createdAt?: string;
  updatedAt?: string;
  completedAt?: string | null;
}

export type RunExperienceStage = 'first_text' | 'first_activity' | 'approval_visible' | 'approval_resume'
  | 'caught_up' | 'final_render' | 'voice_playback';

export interface RunExperience {
  platform: 'web' | 'android' | 'ios' | 'windows';
  coverage?: Array<{ stage: RunExperienceStage; outcome: 'started' | 'discarded' | 'dropped'; count: number }>;
  samples: Array<{ stage: RunExperienceStage; durationMs: number }>;
}

export interface RunOperation {
  kind: string;
  at: string;
  status: string;
  name?: string;
  provider?: string;
  model?: string;
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  reason?: string;
  httpStatus?: number;
  waitMs?: number;
  retries?: number;
}

export interface RunEvaluationSample {
  /** Content-free board counts and aggregate usage, inclusive of the lead. */
  team?: {
    status: 'active' | 'sealed' | 'complete' | 'partial' | 'failed' | 'cancelled';
    tasks: number;
    accepted: number;
    abandoned: number;
    attempts: number;
    retries: number;
    dependencies: number;
    messages: number;
    delivered: number;
    acknowledged?: number;
    artifactVersions?: number;
    evidenceTasks?: number;
    evidenceAccepted?: number;
    reviewsAccepted?: number;
    revisionRequests?: number;
    tree: { partial: boolean; inputTokens?: number; outputTokens?: number; reportedCostMicroUnits?: number };
  };
  version: 1;
  status: string;
  partial: boolean;
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  reportedCostMicroUnits?: number;
  compactions?: number;
  tools: Array<{ tool: string; status: string }>;
  approvals: string[];
  children: string[];
}

export type RunFeedback =
  | { rating: 'positive'; reason?: never }
  | { rating: 'negative'; reason?: 'incorrect' | 'wrong_tool' | 'incomplete' | 'slow' | 'instructions' | 'other' };

export interface RunDiagnostics {
  operations: RunOperation[];
  context?: Record<string, number>;
  warnings: string[];
  truncated: boolean;
}

export interface TeamTurnSummary {
  status: string;
  tasks: number;
  accepted: number;
  attempts: number;
}

export interface TeamInspection extends TeamTurnSummary {
  partial: boolean;
  startedAt?: string;
  finishedAt?: string;
  peakConcurrentAttempts?: number;
  allowances: Array<{
    resource: string;
    limit: number;
    used: number;
    remaining: number;
  }>;
  assignments: Array<{
    key: string;
    role: string;
    state: string;
    dependsOn: string[];
    dependencyWaitMs?: number;
    reviews?: Array<{
      decision: string;
      actor: string;
      attempt?: number;
      decidedAt: string;
    }>;
    attempts: Array<{
      attempt: number;
      childRunId: string;
      worker?: number;
      role?: string;
      status: string;
      admittedAt?: string;
      completedAt?: string;
      decision?: string;
      decidedAt?: string;
      reviewWaitMs?: number;
      approvalWaitMs?: number;
      pendingApproval?: boolean;
      revisionRequested: boolean;
    }>;
  }>;
  messages: Array<{
    senderRunId: string;
    recipientRunId: string;
    queuedAt: string;
    retrievedAt?: string;
    status: 'pending' | 'retrieved' | 'unretrieved' | 'unknown';
  }>;
}

export interface RunInspectionUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  reasoningOutputTokens?: number;
  reportedCostMicroUnits?: number;
  estimatedCostMicroUnits?: number;
}

export type RunInspectionEvent = { at: string } & (
  | { kind: 'state'; state: string }
  | { kind: 'reservation'; usage: RunInspectionUsage; reservedCostMicroUnits?: number }
  | { kind: 'tool'; name: string; status: string }
  | { kind: 'approval'; status: string; decidedAt?: string }
  | { kind: 'subagent'; runId: string; status: RunStatus; completedAt?: string }
);

/** Owner-scoped configuration markers from admission, when diagnostics are enabled. */
export interface RunVersions {
  instructions?: string;
  tools?: string;
  settings?: string;
  agent?: string;
  release?: string;
}

/** Turn totals include its owned descendants. Context counts refer to the top-level run. */
export interface ConversationTurn extends Pick<RunInspection,
  'runId' | 'status' | 'createdAt' | 'completedAt' | 'model' | 'versions' | 'usage'
> {
  team?: TeamTurnSummary;
  historyMessages?: number;
  inputContextTokens?: number;
  toolCalls: number;
  childRuns: number;
}

/** Newest first. Totals cover this page, including each owned descendant exactly once. */
export interface ConversationInspection {
  conversationId: string;
  turns: ConversationTurn[];
  usage: RunInspection['usage'];
  childUsage: RunInspection['usage'];
  models: Array<{ model?: string; usage: RunInspection['usage'] }>;
  toolCalls: number;
  childRuns: number;
  modelSwitches: number;
  partial: boolean;
  nextBefore?: string;
}

/** Single-run usage excludes child reservations. The tree reports aggregate usage separately. */
export interface RunInspection {
  team?: TeamInspection;
  versions?: RunVersions;
  diagnostics?: RunDiagnostics;
  feedback?: RunFeedback;
  feedbackEnabled?: boolean;
  tree?: {
    nodes: Array<{
      runId: string;
      parentRunId?: string;
      model?: string;
      status: string;
      createdAt: string;
      completedAt?: string;
      usage: RunInspection['usage'];
    }>;
    partial: boolean;
    usage: RunInspection['usage'];
  };

  runId: string;
  status: RunStatus;
  statusDetail?: RunStatusDetail;
  origin?: string;
  createdAt: string;
  completedAt?: string;
  model?: string;
  admissionTraceId?: string;
  context: {
    historyMessages?: number;
    availableTools?: number;
    scope?: 'default' | 'project-only';
    memoryClaims?: number;
    compactions?: number;
    contextCountingSkips?: number;
  };
  usage: RunInspectionUsage & {
    reservations: number;
    missingTokenReports: number;
    unpriced: number;
  };
  timeline: RunInspectionEvent[];
  gaps: Array<'snapshot_unavailable' | 'events_unavailable' | 'records_limited'>;
}

export interface CreateRunParams {
  audioUnderstanding?: import('../models/llms/LLMInfo').AudioUnderstandingOptions;
  fastMode?: boolean;
  videoUnderstanding?: import('../models/llms/LLMInfo').VideoUnderstandingOptions;
  /** Apply a saved painted mask to the first image in this message using the selected editor. */
  imageEditSelection?: { readonly model: string; readonly maskMediaId: string; readonly maskSourceMediaId: string };
  conversationId: string;
  content: MessageContentInput[];
  model?: string;
  instructions?: string;
  tools?: ToolReference[];
  settings?: LLMSettings;
  /** Optional limits and context policy; task Runs use checkpointed execution by default. */
  execution?: RunExecutionSettings;
  workspaceIds?: string[];
  computerId?: string;
  prompt?: {
    id: string;
    variables?: Record<string, string>;
  };

  /**
   * Controls whether the underlying LLM provider should be called in streaming mode.
   * - true / undefined => stream if supported, otherwise fallback
   * - false => force non-streaming provider call
   */
  providerStreamingEnabled?: boolean;
}

export interface RunExecutionSettings {
  /** @deprecated Omit this field. Task Runs are always checkpointed; false is rejected by the backend. */
  durable?: boolean;
  /** Null requests no limit, subject to the backend operator's policy. */
  maxToolCallRounds?: number | null;
  maxDurationMs?: number | null;
  budget?: Omit<RunSharedBudgetLimits, 'deadlineAt'>;
  context?: {
    mode: 'disabled' | 'auto';
    /** On unsupported counting: pause, skip text compaction, or compact eligible text.
     * Omission inherits operator policy; without a configured policy, pause applies.
     * Portable media retention remains active in auto mode for all three policies. */
    unsupportedContent?: 'pause' | 'preserve' | 'compact_text';
    contextWindowTokens?: number;
    triggerRatio?: number;
    targetRatio?: number;
  };
}

export interface RunExecutionStatus {
  runId: string;
  /** Older persisted settings may omit the version; reading them never upgrades execution state. */
  settings?: RunExecutionSettings & { version?: 1; deadlineAt?: string };
  consumedToolRounds: number;
  compactions: number;
  /** Successful request preparations that preserved uncountable content. Older servers omit this. */
  contextCountingSkips?: number;
  recoveryRequired: boolean;
  budgetRequired?: boolean;
  policyRevision?: number;
  sharedBudget?: RunSharedBudget;
  uncertainToolCallIds: string[];
}

export interface RunSharedBudgetLimits {
  maxRequests?: number | null;
  maxAdmissions?: number | null;
  maxReservedInputTokens?: number | null;
  maxReservedOutputTokens?: number | null;
  maxReservedCostMicroUnits?: number | null;
  /** Absolute UTC Unix milliseconds; null removes the deadline. */
  deadlineAt?: number | null;
}

export interface RunSharedBudget {
  rootRunId: string;
  revision: number;
  limits: RunSharedBudgetLimits;
  modelRequestCount: number;
  admissionCount: number;
  reservedInputTokens: number;
  reservedOutputTokens: number;
  reservedCostMicroUnits: number;
  unknownInputRequests: number;
  unknownCostRequests: number;
  unresolvedCostRequests?: number;
  estimatedCostMicroUnits?: number;
  estimatedCostRequests?: number;
  legacyUsagePolicyUnknown?: boolean;
}

export interface RunExecutionPolicyExtension {
  idempotencyKey: string;
  expectedRevision: number;
  limits: { maxToolCallRounds?: number | null; deadlineAt?: string | null };
}

export interface RunSharedBudgetExtension {
  idempotencyKey: string;
  expectedRevision: number;
  limits: RunSharedBudgetLimits;
}

export interface CreateRunResponse {
  runId: string;
  conversationId: string;
  triggerMessageId?: string | null;
  status: RunStatus;
}

export interface RunResultMessage {
  id?: string;
  sequence?: number;
  role?: string;
  content: MessageContentItem[];
  conversationId?: string;
  conversationSources?: NonNullable<MessageRecord['conversationSources']>;
  webSources?: NonNullable<MessageRecord['webSources']>;
  voice?: NonNullable<MessageRecord['voice']>;
  realtime?: NonNullable<MessageRecord['realtime']>;
}

export interface RunResultResponse {
  runId: string;
  status: RunStatus | string;
  message?: RunResultMessage | null;
  errorMessage?: string | null;
  errorCode?: string | null;
  errorRetryable?: boolean | null;
}

export interface CancelRunResponse {
  runId: string;
  status: "cancelling" | "cancelled";
}

export interface RunRecoveryPartialMessage {
  voice?: NonNullable<MessageRecord["voice"]>;
  conversationSources?: NonNullable<MessageRecord['conversationSources']>;
  webSources?: NonNullable<MessageRecord['webSources']>;
  messageId?: string | null;
  contentItems: MessageContentItem[];
}

export interface RunRecoveryResponse {
  voiceContext?: {
    sessionId: string;
    taskId: string;
    taskRevision: number;
    holdId: string;
    answerFailure?: { commandId: string };
    question: string
  };
  runId: string;
  conversationId: string;
  status: RunStatus;
  statusDetail?: RunStatusDetail | string | null;
  latestSequence: number;
  partialMessage: RunRecoveryPartialMessage | null;
  resultMessageId?: string | null;
  errorMessage?: string | null;
  errorCode?: string | null;
  errorRetryable?: boolean | null;
  pendingApproval?: PendingRunApproval | null;
}

export interface RunsRequestOptions {
  token?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  after?: number;
}

export interface ListRunsOptions extends RunsRequestOptions {
  limit?: number;
  /** Filter queued/running Runs before applying the limit. */
  activeOnly?: boolean;

  /** Filter by whether a Run has spawned workers, before applying the limit. */
  hasSubagents?: boolean;
}

export interface PollRunUntilTerminalOptions {
  intervalMs?: number;
  timeoutMs?: number;
  onPoll?: (run: RunDto) => void | Promise<void>;
}

export interface RunStreamHandlers {
  onEvent?: (event: string, data: any, sequence?: number) => void | Promise<void>;
  onMessageDelta?: (delta: string, data: any, sequence?: number) => void | Promise<void>;
  onIntermediateMessageDelta?: (delta: string, data: any, sequence?: number) => void | Promise<void>;
  onReasoningDelta?: (delta: string, data: any, sequence?: number) => void | Promise<void>;
  onReasoningDone?: (text: string, data: any, sequence?: number) => void | Promise<void>;
  onToolCall?: (toolName: string, data: any, sequence?: number) => void | Promise<void>;
  onToolInvocationUpdated?: (toolInvocation: MessageContentItem, data: any, sequence?: number) => void | Promise<void>;
  onMessageCompleted?: (data: any, sequence?: number) => void | Promise<void>;
  onIntermediateMessageCompleted?: (data: any, sequence?: number) => void | Promise<void>;
  onRunCompleted?: (data: any, sequence?: number) => void | Promise<void>;
  onRunCancelled?: (data: any, sequence?: number) => void | Promise<void>;
  onApprovalRequired?: (approval: PendingRunApproval, data: any, sequence?: number) => void | Promise<void>;
  onApprovalApproved?: (data: any, sequence?: number) => void | Promise<void>;
  onApprovalRejected?: (data: any, sequence?: number) => void | Promise<void>;
  onError?: (data: any, sequence?: number) => void | Promise<void>;
}

export interface StreamRunEventsResult {
  message?: RunResultMessage;
  lastSequence?: number;
  terminalEvent?: "run.completed" | "run.cancelled" | "run.failed" | "error";
  terminalPayload?: any;
  approvalRequired?: PendingRunApproval;
  resultMessageId?: string | null;
  assistantText: string;
  reasoningText: string;
}

export interface CreateAndPollRunResult {
  run: CreateRunResponse;
  finalRun: RunDto;
  result: RunResultResponse | null;
}

export interface CreateAndStreamRunResult {
  run: CreateRunResponse;
  stream: StreamRunEventsResult;
  result: RunResultResponse | null;
}

type TransportLike = {
  request(path: string, init?: RequestInit, token?: string): Promise<Response>;
};

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const isBrowserRunStreamTimingEnabled = () => {
  if (typeof window === "undefined") {
    return false;
  }

  try {
    return window.localStorage.getItem("gaia:run-stream-timing") === "true";
  } catch {
    return false;
  }
};

const logBrowserRunStreamTiming = (message: string, data: Record<string, unknown>) => {
  if (!isBrowserRunStreamTimingEnabled()) {
    return;
  }

  console.debug(message, data);
};

export class RunsClient {
  constructor(private readonly transport: TransportLike) {}

  /** Ask for a single reaction to an activity or, with opt-in, to the user text starting this Run. */
  async decideCompanion(
    runId: string,
    input: RunCompanionDirectionRequest,
    options?: RunsRequestOptions
  ): Promise<VoiceCompanionDirection> {
    const previous = input.previous;
    const body = {
      ...(input.dialogue === true ? { dialogue: true, personalize: input.personalize } : { activity: input.activity }),
      style: input.style,
      previous: previous && {
        gesture: previous.gesture, face: previous.face, mood: previous.mood,
        delivery: previous.delivery, style: previous.style,
      },
      recent: input.recent?.map(({ gesture, face }) => ({ gesture, face })),
    };
    const response = await this.transport.request(`/runs/${encodeURIComponent(runId)}/companion/decisions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      body: JSON.stringify(body),
      signal: options?.signal,
    }, options?.token);

    if (!response.ok)
      throw await createApiClientError(response, 'Unable to direct the Run companion');

    return response.json();
  }

  async answerVoiceClarification(
    context: NonNullable<RunRecoveryResponse['voiceContext']>,
    text: string,
    commandId: string,
    options?: RunsRequestOptions
  ): Promise<{ status: string }> {
    const response = await this.transport.request(`/voice/sessions/${encodeURIComponent(context.sessionId)}/tasks/${encodeURIComponent(context.taskId)}/clarifications`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      body: JSON.stringify({ holdId: context.holdId, text, commandId }),
      signal: options?.signal,
    }, options?.token);

    if (!response.ok)
      throw await createApiClientError(response, 'Unable to submit clarification');

    return response.json();
  }

  async listRuns(conversationId: string, options?: ListRunsOptions): Promise<RunDto[]> {
    const query = new URLSearchParams({ conversationId });

    if (options?.limit !== undefined)
      query.set('limit', String(options.limit));

    if (options?.activeOnly !== undefined)
      query.set('activeOnly', String(options.activeOnly));

    if (options?.hasSubagents !== undefined)
      query.set('hasSubagents', String(options.hasSubagents));

    const response = await this.transport.request(
      `/runs?${query.toString()}`,
      { method: 'GET', headers: options?.headers, signal: options?.signal },
      options?.token,
    );

    if (!response.ok)
      throw await createApiClientError(response, 'Failed to list Runs');

    const body = await response.json() as { runs: RunDto[] };

    return body.runs;
  }

  async createRun(
    params: CreateRunParams,
    options?: RunsRequestOptions
  ): Promise<CreateRunResponse> {
    const body = {
      conversationId: params.conversationId,
      content: params.content,
      ...(params.fastMode && { fastMode: params.fastMode }),
      ...(params.audioUnderstanding && { audioUnderstanding: params.audioUnderstanding }),
      ...(params.videoUnderstanding && { videoUnderstanding: params.videoUnderstanding }),
      ...(params.imageEditSelection ? { imageEditSelection: params.imageEditSelection } : {}),
      ...(params.model ? { model: params.model } : {}),
      ...(params.instructions ? { instructions: params.instructions } : {}),
      ...(params.tools ? { tools: params.tools } : {}),
      ...(params.settings ? { settings: params.settings } : {}),
      ...(params.execution ? { execution: params.execution } : {}),
      ...(params.workspaceIds ? { workspaceIds: params.workspaceIds } : {}),
      ...(params.computerId ? { computerId: params.computerId } : {}),
      ...(params.prompt ? { prompt: params.prompt } : {}),
      ...(typeof params.providerStreamingEnabled === "boolean"
        ? { providerStreamingEnabled: params.providerStreamingEnabled }
        : {})
    };

    const headers = new Headers(options?.headers);

    headers.set('Content-Type', 'application/json');

    const response = await this.transport.request(
      `/runs`,
      {
        method: "POST",
        headers: Object.fromEntries(headers.entries()),
        body: JSON.stringify(body),
        signal: options?.signal
      },
      options?.token
    );

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to create run: ${response.status}`);
    }

    return response.json();
  }

  async getRun(runId: string, options?: RunsRequestOptions): Promise<RunDto> {
    const response = await this.transport.request(
      `/runs/${runId}`,
      {
        method: "GET",
        headers: {
          ...(options?.headers || {})
        },
        signal: options?.signal
      },
      options?.token
    );

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to get run: ${response.status}`);
    }

    return response.json();
  }

  async getRunRecovery(runId: string, options?: RunsRequestOptions): Promise<RunRecoveryResponse> {
    const response = await this.transport.request(
      `/runs/${runId}/recovery`,
      {
        method: "GET",
        headers: {
          ...(options?.headers || {})
        },
        signal: options?.signal
      },
      options?.token
    );

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to get run recovery: ${response.status}`);
    }

    return response.json();
  }

  async getRunResult(runId: string, options?: RunsRequestOptions): Promise<RunResultResponse> {
    const response = await this.transport.request(
      `/runs/${runId}/result`,
      {
        method: "GET",
        headers: {
          ...(options?.headers || {})
        },
        signal: options?.signal
      },
      options?.token
    );

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to get run result: ${response.status}`);
    }

    return response.json();
  }

  async cancelRun(runId: string, options?: RunsRequestOptions): Promise<CancelRunResponse> {
    const response = await this.transport.request(
      `/runs/${runId}/cancel`,
      {
        method: "POST",
        headers: {
          ...(options?.headers || {})
        },
        signal: options?.signal
      },
      options?.token
    );

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to cancel run: ${response.status}`);
    }

    return response.json();
  }

  async getRunToolResult(
    runId: string, checkpointId: string, providerCallId: string, options?: RunsRequestOptions,
  ): Promise<{ providerCallId: string; executionStatus: 'succeeded' | 'failed' | 'skipped'; output?: unknown; error?: unknown }> {
    const path = [runId, checkpointId, providerCallId].map(encodeURIComponent);
    const response = await this.transport.request(`/runs/${path[0]}/tool-results/${path[1]}/${path[2]}`, {
      method: 'GET', headers: options?.headers, signal: options?.signal,
    }, options?.token);

    if (!response.ok) throw await createApiClientError(response, 'Failed to load Run tool result');

    return response.json();
  }

  async getRunExperienceConfig(options?: RunsRequestOptions): Promise<{
    sampleRate: number;
    inspectionEnabled: boolean;
    conversationInspectionEnabled?: boolean;
    coverageEnabled?: boolean;
  }> {
    const response = await this.transport.request('/runs/experience/config', {
      method: 'GET', headers: options?.headers, signal: options?.signal,
    }, options?.token);
    if (!response.ok) throw await createApiClientError(response, 'Failed to load timing settings');

    return response.json();
  }

  async recordRunExperience(batch: RunExperience, options?: RunsRequestOptions): Promise<void> {
    await this.submitObservation('/runs/experience', {
      platform: batch.platform,
      coverage: batch.coverage?.map(({ stage, outcome, count }) => ({ stage, outcome, count })),
      samples: batch.samples.map(({ stage, durationMs }) => ({ stage, durationMs })),
    }, options);
  }

  async rateRun(runId: string, feedback: RunFeedback, options?: RunsRequestOptions): Promise<void> {
    const value: RunFeedback = feedback.rating === 'positive'
      ? { rating: feedback.rating }
      : { rating: feedback.rating, reason: feedback.reason };
    await this.submitObservation('/runs/' + encodeURIComponent(runId) + '/feedback', value, options);
  }

  private async submitObservation(path: string, data: RunFeedback | RunExperience, options?: RunsRequestOptions) {
    const response = await this.transport.request(path, {
      method: 'POST', signal: options?.signal,
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      body: JSON.stringify(data),
    }, options?.token);
    if (!response.ok) throw await createApiClientError(response, 'Failed to submit observation');
  }

  async getRunEvaluationSample(runId: string, options?: RunsRequestOptions): Promise<RunEvaluationSample> {
    const response = await this.transport.request('/runs/' + encodeURIComponent(runId) + '/inspection/sample', {
      method: 'GET', headers: options?.headers, signal: options?.signal,
    }, options?.token);

    if (!response.ok) throw await createApiClientError(response, 'Failed to export the evaluation sample');

    return response.json();
  }

  async getConversationInspection(
    conversationId: string,
    options?: RunsRequestOptions & { before?: string },
  ): Promise<ConversationInspection> {
    const path = '/runs/conversations/' + encodeURIComponent(conversationId) + '/inspection';
    const query = options?.before ? '?before=' + encodeURIComponent(options.before) : '';
    const response = await this.transport.request(path + query, {
      method: 'GET', headers: options?.headers, signal: options?.signal,
    }, options?.token);

    if (!response.ok) throw await createApiClientError(response, 'Failed to inspect conversation');

    return response.json();
  }

  async getRunInspection(runId: string, options?: RunsRequestOptions): Promise<RunInspection> {
    const response = await this.transport.request(`/runs/${encodeURIComponent(runId)}/inspection`, {
      method: 'GET', headers: options?.headers, signal: options?.signal,
    }, options?.token);

    if (!response.ok) throw await createApiClientError(response, 'Failed to inspect Run');

    return response.json();
  }

  async getRunExecutionStatus(runId: string, options?: RunsRequestOptions): Promise<RunExecutionStatus> {
    const response = await this.transport.request(`/runs/${encodeURIComponent(runId)}/execution`, {
      method: 'GET', headers: options?.headers, signal: options?.signal,
    }, options?.token);

    if (!response.ok) throw await createApiClientError(response, 'Failed to load Run execution status');

    return response.json();
  }

  async extendExecutionPolicy(runId: string, extension: RunExecutionPolicyExtension, options?: RunsRequestOptions): Promise<{ revision: number; settings: RunExecutionSettings & { deadlineAt?: string } }> {
    const response = await this.transport.request(`/runs/${encodeURIComponent(runId)}/execution/extend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      signal: options?.signal,
      body: JSON.stringify(extension),
    }, options?.token);

    if (!response.ok) throw await createApiClientError(response, 'Failed to extend Run execution policy');

    return response.json();
  }

  async extendSharedBudget(runId: string, extension: RunSharedBudgetExtension, options?: RunsRequestOptions): Promise<RunSharedBudget> {
    const response = await this.transport.request(`/runs/${encodeURIComponent(runId)}/budget/extend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      signal: options?.signal,
      body: JSON.stringify(extension),
    }, options?.token);

    if (!response.ok) throw await createApiClientError(response, 'Failed to extend shared Run budget');

    return response.json();
  }

  async resumeInterruptedRun(runId: string, options?: RunsRequestOptions): Promise<{ runId: string; status: 'queued' }> {
    const response = await this.transport.request(`/runs/${encodeURIComponent(runId)}/resume`, {
      method: 'POST', headers: options?.headers, signal: options?.signal,
    }, options?.token);

    if (!response.ok) throw await createApiClientError(response, 'Failed to resume Run');

    return response.json();
  }

  async approveRunApproval(
    runId: string,
    approvalRequestId: string,
    options?: RunsRequestOptions
  ): Promise<{ status: string }> {
    const response = await this.transport.request(
      `/runs/${runId}/approvals/${approvalRequestId}/approve`,
      {
        method: "POST",
        headers: {
          ...(options?.headers || {})
        },
        signal: options?.signal
      },
      options?.token
    );

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to approve run approval: ${response.status}`);
    }

    return response.json();
  }

  async rejectRunApproval(
    runId: string,
    approvalRequestId: string,
    options?: RunsRequestOptions
  ): Promise<{ status: string }> {
    const response = await this.transport.request(
      `/runs/${runId}/approvals/${approvalRequestId}/reject`,
      {
        method: "POST",
        headers: {
          ...(options?.headers || {})
        },
        signal: options?.signal
      },
      options?.token
    );

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to reject run approval: ${response.status}`);
    }

    return response.json();
  }

  async pollRunUntilTerminal(
    runId: string,
    pollOptions?: PollRunUntilTerminalOptions,
    requestOptions?: RunsRequestOptions
  ): Promise<RunDto> {
    const intervalMs = pollOptions?.intervalMs ?? 2000;
    const timeoutMs = pollOptions?.timeoutMs;
    const startedAt = Date.now();

    while (true) {
      const run = await this.getRun(runId, requestOptions);

      await pollOptions?.onPoll?.(run);

      if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") {
        return run;
      }

      if (typeof timeoutMs === "number" && Date.now() - startedAt >= timeoutMs) {
        throw new Error(`Polling timed out after ${timeoutMs}ms for run ${runId}`);
      }

      await delay(intervalMs);
    }
  }

  async streamRunEvents(
    runId: string,
    handlers: RunStreamHandlers = {},
    options?: RunsRequestOptions
  ): Promise<StreamRunEventsResult> {
    const query = typeof options?.after === "number" ? `?after=${options.after}` : "";

    const response = await this.transport.request(
      `/runs/${runId}/events${query}`,
      {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          ...(options?.headers || {})
        },
        signal: options?.signal
      },
      options?.token
    );

    if (!response.ok) {
      throw await createApiClientError(response, `Failed to open run event stream: ${response.status}`);
    }

    if (!response.body) {
      throw new Error("No SSE response body returned for run event stream");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();

    let buffer = "";
    let lastSequence: number | undefined;
    let terminalEvent: StreamRunEventsResult["terminalEvent"];
    let terminalPayload: any;
    let approvalRequired: PendingRunApproval | undefined;
    let resultMessageId: string | null | undefined;
    let assistantText = "";
    let reasoningText = "";
    const streamOpenedAt = Date.now();
    let lastChunkReceivedAt: number | undefined;
    let reachedEof = false;

    logBrowserRunStreamTiming("[RunsClient] Opened run event stream", {
      runId,
      after: options?.after ?? null,
    });

    try {
      while (true) {
        const { done, value } = await reader.read();

        if (done) {
          reachedEof = true;
          buffer += decoder.decode();

          if (!buffer.trim())
            break;

          buffer += "\n\n";
        } else {
          buffer += decoder.decode(value, { stream: true });
        }

        const rawEvents = buffer.split("\n\n");

        buffer = rawEvents.pop() || "";

        for (const rawEvent of rawEvents) {
          const parsed = this.parseSseEvent(rawEvent);

          if (!parsed.event)
            continue;

          const chunkReceivedAt = Date.now();

          logBrowserRunStreamTiming("[RunsClient] Received SSE event", {
            runId,
            event: parsed.event,
            sequence: parsed.sequence ?? null,
            msSinceStreamOpen: chunkReceivedAt - streamOpenedAt,
            msSincePreviousChunk: lastChunkReceivedAt ? chunkReceivedAt - lastChunkReceivedAt : null,
          });
          lastChunkReceivedAt = chunkReceivedAt;

          lastSequence = parsed.sequence;

          await handlers.onEvent?.(parsed.event, parsed.data, parsed.sequence);

          if (parsed.event === "message.delta" && parsed.data?.delta) {
            assistantText += parsed.data.delta;

            await handlers.onMessageDelta?.(parsed.data.delta, parsed.data, parsed.sequence);
          }

          if (parsed.event === "message.intermediate.delta" && parsed.data?.delta) {
            await handlers.onIntermediateMessageDelta?.(parsed.data.delta, parsed.data, parsed.sequence);
          }

          if (parsed.event === "message.reasoning_text.delta" && parsed.data?.delta) {
            reasoningText += parsed.data.delta;

            await handlers.onReasoningDelta?.(parsed.data.delta, parsed.data, parsed.sequence);
          }

          if (parsed.event === "message.reasoning_text.done" && parsed.data?.text) {
            await handlers.onReasoningDone?.(parsed.data.text, parsed.data, parsed.sequence);
          }

          if (parsed.event === "tool_call" && parsed.data?.tool_name) {
            await handlers.onToolCall?.(parsed.data.tool_name, parsed.data, parsed.sequence);
          }

          if (parsed.event === "message.tool_invocation.updated" && parsed.data?.toolInvocation) {
            await handlers.onToolInvocationUpdated?.(parsed.data.toolInvocation, parsed.data, parsed.sequence);
          }

          if (parsed.event === "message.completed") {
            resultMessageId = parsed.data?.message?.id ?? resultMessageId;

            await handlers.onMessageCompleted?.(parsed.data, parsed.sequence);
          }

          if (parsed.event === "message.intermediate.completed") {
            await handlers.onIntermediateMessageCompleted?.(parsed.data, parsed.sequence);
          }

          if (parsed.event === "approval.required") {
            approvalRequired = {
              approvalRequestId: parsed.data?.approvalRequestId,
              checkpointId: parsed.data?.checkpointId,
              summary: parsed.data?.summary ?? "Approve tool execution",
              status: "pending",
              createdAt: parsed.data?.createdAt ?? new Date().toISOString(),
              gatedToolCalls: Array.isArray(parsed.data?.gatedToolCalls)
                ? parsed.data.gatedToolCalls
                : [],
              completedToolCalls: Array.isArray(parsed.data?.completedToolCalls)
                ? parsed.data.completedToolCalls
                : [],
            };

            await handlers.onApprovalRequired?.(approvalRequired, parsed.data, parsed.sequence);
          }

          if ((parsed.event === "approval.approved" || parsed.event === "approval.rejected")
            && approvalRequired?.approvalRequestId === parsed.data?.approvalRequestId) {
            approvalRequired = undefined;
          }

          if (parsed.event === "approval.approved") {
            await handlers.onApprovalApproved?.(parsed.data, parsed.sequence);
          }

          if (parsed.event === "approval.rejected") {
            await handlers.onApprovalRejected?.(parsed.data, parsed.sequence);
          }

          if (parsed.event === "run.completed") {
            resultMessageId = parsed.data?.message?.id ?? parsed.data?.resultMessageId ?? resultMessageId;

            if (Array.isArray(parsed.data?.message?.content)) {
              assistantText = parsed.data.message.content
                .filter((item: MessageContentItem) => item.type === 'text')
                .map((item: { text: string }) => item.text)
                .join('');
            }

            terminalEvent = "run.completed";
            terminalPayload = parsed.data;

            await handlers.onRunCompleted?.(parsed.data, parsed.sequence);

            break;
          }

          if (parsed.event === "run.cancelled") {
            resultMessageId = parsed.data?.resultMessageId ?? resultMessageId;
            terminalEvent = "run.cancelled";
            terminalPayload = parsed.data;

            await handlers.onRunCancelled?.(parsed.data, parsed.sequence);

            break;
          }

          if (parsed.event === "run.failed" || parsed.event === "error") {
            resultMessageId = parsed.data?.resultMessageId ?? resultMessageId;
            terminalEvent = parsed.event as "run.failed" | "error";
            terminalPayload = parsed.data;

            await handlers.onError?.(parsed.data, parsed.sequence);

            break;
          }
        }

        if (terminalEvent || approvalRequired) {
          break;
        }

        if (done)
          break;
      }
    } finally {
      if (!reachedEof) {
        try {
          await reader.cancel();
        } catch {
          // Best-effort cleanup must not mask the stream result or failure.
        }
      }

      try {
        reader.releaseLock();
      } catch {
        // no-op
      }
    }

    return {
      lastSequence,
      ...(Array.isArray(terminalPayload?.message?.content) ? { message: terminalPayload.message as RunResultMessage } : {}),
      terminalEvent,
      terminalPayload,
      approvalRequired,
      resultMessageId,
      assistantText,
      reasoningText
    };
  }

  async createAndPollResult(
    params: CreateRunParams,
    pollOptions?: PollRunUntilTerminalOptions,
    requestOptions?: RunsRequestOptions
  ): Promise<CreateAndPollRunResult> {
    const run = await this.createRun(params, requestOptions);
    const finalRun = await this.pollRunUntilTerminal(run.runId, pollOptions, requestOptions);

    if (finalRun.status !== "completed") {
      return {
        run,
        finalRun,
        result: null
      };
    }

    const result = await this.getRunResult(run.runId, requestOptions);

    return {
      run,
      finalRun,
      result
    };
  }

  async createAndStreamResult(
    params: CreateRunParams,
    handlers: RunStreamHandlers = {},
    requestOptions?: RunsRequestOptions
  ): Promise<CreateAndStreamRunResult> {
    const run = await this.createRun(params, requestOptions);
    const stream = await this.streamRunEvents(run.runId, handlers, requestOptions);

    if (stream.terminalEvent !== "run.completed") {
      return {
        run,
        stream,
        result: null
      };
    }

    const result: RunResultResponse = stream.message
      ? { runId: run.runId, status: 'completed', message: stream.message }
      : await this.getRunResult(run.runId, requestOptions);

    return { run, stream, result };
  }

  private parseSseEvent(rawEvent: string): {
    sequence?: number;
    event: string | null;
    data: any;
  } {
    let sequence: number | undefined;
    let event: string | null = null;
    const dataLines: string[] = [];

    for (const line of rawEvent.split("\n")) {
      if (!line || line.startsWith(":"))
        continue;

      if (line.startsWith("id:")) {
        const parsed = Number(line.slice("id:".length).trim());

        if (!Number.isNaN(parsed)) {
          sequence = parsed;
        }

        continue;
      }

      if (line.startsWith("event:")) {
        event = line.slice("event:".length).trim();
        continue;
      }

      if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trim());
      }
    }

    const rawData = dataLines.join("\n");
    let data: any = {};

    if (rawData) {
      try {
        data = JSON.parse(rawData);
      } catch {
        data = { raw: rawData };
      }
    }

    return {
      sequence,
      event,
      data
    };
  }
}
