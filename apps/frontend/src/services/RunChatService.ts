import { RunExperience } from '../telemetry/RunExperience';
import { chatAttachmentKind } from '../utils/chatAttachments';
import {
  GaiaFrameworkClient,
  type CreateRunParams,
  type RunRecoveryResponse,
  type RunDto,
  type PendingRunApproval,
  type RunResultResponse,
  type RunStreamHandlers,
  type ToolReference,
  type MessageContentInput,
  type MessageContentItem,
  type MessageRecord,
  type LLMSettings,
} from '@gaia-framework/browser-sdk';
import { toolActivity } from '../utils/voice/companionActivity';
import { SUBAGENT_ACTIVITY_EVENT } from './SubagentsService';
import { mergeToolInvocation } from '../utils/toolInvocationState';
import { getSavedMessageMetadata, getRecoverySnapshotMetadata, reconcileSavedMessageMetadata } from '../utils/runMessageUtils';

const SSE_MAX_RECOVERY_ATTEMPTS = 3;
const SSE_RECOVERY_DELAYS_MS = [750, 1500];
const POLLING_INTERVAL_MS = 2000;
const INACTIVE_RUN_DETAILS = new Set(['waiting_for_approval', 'waiting_for_budget', 'waiting_for_recovery', 'cancelling']);
const RESULT_LOOKUP_DELAYS_MS = [200, 400, 800, 1200, 2000];

export type RunChatMessageContent = MessageContentItem;

export interface RunChatStreamHandlers extends RunStreamHandlers {
  onRunCreated?: (
    runId: string,
    conversationId: string,
    triggerMessageId?: string | null,
  ) => void | Promise<void>;
  onIntermediateMessageDelta?: (delta: string, data: any, sequence?: number) => void | Promise<void>;
}

export interface SendRunChatMessageOptions {
  /** Local eligibility captured on Send. Never forward it to createRun. */
  companion?: { owner: string; personalize: boolean };
  computerId?: string;
  workspaceId?: string;
  settings?: LLMSettings;
  model?: string;
  images?: Array<{ type: string; data: string; mediaId?: string; urlExpiresAt?: string }>;
  imageMediaIds?: string[];
  fastMode?: boolean;
  audioUnderstanding?: CreateRunParams['audioUnderstanding'];
  videoUnderstanding?: CreateRunParams['videoUnderstanding'];
  imageEditSelection?: CreateRunParams['imageEditSelection'];
  instructions?: string;
  tools?: string[];
  providerStreamingEnabled?: boolean;
}

export interface RunChatStreamResponse extends Pick<MessageRecord, 'conversationSources' | 'webSources' | 'voice'> {
  runId: string;
  conversationId: string;
  resultMessageId?: string | null;
  content: RunChatMessageContent[];
  text: string;
  reasoningText: string;
  finalStatus: 'completed' | 'cancelled' | 'failed' | 'waiting_for_approval' | 'error';
  result: RunResultResponse | null;
  terminalPayload?: any;
  pendingApproval?: PendingRunApproval;
}

export interface RecoverRunResponse {
  run: RunDto;
  snapshot: RunRecoveryResponse;
  result: (RunResultResponse & { errorMessage?: string | null }) | null;
  finalStatus: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';
}

export interface TerminalRunState {
  run: RunDto;
  result: (RunResultResponse & { errorMessage?: string | null }) | null;
  finalStatus: 'completed' | 'cancelled' | 'failed';
}

export interface ContinueRecoveredRunOptions {
  signal?: AbortSignal;
}

export interface RecoverRunOptions {
  signal?: AbortSignal;
}

export interface FindLatestActiveRunOptions {
  signal?: AbortSignal;
}

export interface WaitForTerminalRunOptions {
  signal?: AbortSignal;
}

export interface CancelRunOptions {
  signal?: AbortSignal;
}

export interface CancelRunResponse {
  runId: string;
  status: 'cancelling' | 'cancelled';
}

interface RunStreamAccumulator extends Pick<MessageRecord, 'conversationSources' | 'webSources' | 'voice'> {
  lastSequence?: number;
  retainedSequence?: number;
  resultMessageId?: string | null;
  assistantText: string;
  reasoningText: string;
  retainedContent: MessageContentItem[];
  terminalEvent?: 'run.completed' | 'run.cancelled' | 'run.failed' | 'error';
  terminalPayload?: any;
  pendingApproval?: PendingRunApproval;
}

export type RunPause = 'waiting_for_budget' | 'waiting_for_recovery';

export type RunProgress =
  | { runId: string; state: 'started'; conversationId: string; hasText: boolean; companion?: SendRunChatMessageOptions['companion'] }
  | { runId: string; state: RunPause | 'responding' | 'researching' | 'tool' | 'working' | 'completed' | 'failed' | 'cancelled' };

export class RunChatService {
  readonly experience: RunExperience;

  constructor(private readonly client: GaiaFrameworkClient) {
    this.experience = new RunExperience(client.runs);
  }

  private readonly observers = new Set<(event: RunProgress) => void>();
  // An open Computer stream can park indefinitely, including while the
  // companion is disabled. Remember only its reason until the stream exits.
  private readonly paused = new Map<string, RunPause>();

  pausedStatus(runId: string) {
    return this.paused.get(runId);
  }

  private reconcilePause(runId: string, snapshot: Pick<RunDto, 'status' | 'statusDetail'>, reconnecting = false) {
    const detail = snapshot.statusDetail;
    if (snapshot.status === 'running' && (detail === 'waiting_for_budget' || detail === 'waiting_for_recovery')) {
      if (this.paused.get(runId) !== detail) this.report({ runId, state: detail });
    } else if ((reconnecting || this.paused.has(runId)) && (snapshot.status === 'running' || snapshot.status === 'queued')) {
      this.report({ runId, state: 'working' });
    }
  }

  observeProgress(listener: (event: RunProgress) => void) {
    this.observers.add(listener);
    return () => { this.observers.delete(listener); };
  }

  private report(event: RunProgress, recipients = this.observers) {
    if (event.state === 'cancelled' || event.state === 'failed') {
      this.experience.forget(event.runId);
      this.experience.forget('resume:' + event.runId);
    }
    if (event.state === 'waiting_for_budget' || event.state === 'waiting_for_recovery') this.paused.set(event.runId, event.state);
    else this.paused.delete(event.runId);
    for (const listener of recipients) {
      if (!this.observers.has(listener)) continue;
      // A display failure must never interrupt a run or trigger an SSE retry.
      try { listener(event); } catch { /* progress is optional */ }
    }
  }

  decideCompanion(runId: string, input: Parameters<GaiaFrameworkClient['runs']['decideCompanion']>[1], signal: AbortSignal) {
    return this.client.runs.decideCompanion(runId, input, { signal });
  }

  async listConversationRuns(conversationId: string, signal?: AbortSignal): Promise<RunDto[]> {
    return this.client.runs.listRuns(conversationId, { limit: 200, signal });
  }

  rateRun(runId: string, feedback: import('@gaia-framework/browser-sdk').RunFeedback, signal: AbortSignal) {
    return this.client.runs.rateRun(runId, feedback, { signal });
  }

  getConversationInspection(conversationId: string, before: string | undefined, signal: AbortSignal) {
    return this.client.runs.getConversationInspection(conversationId, { before, signal });
  }

  getRunEvaluationSample(runId: string, signal: AbortSignal) {
    return this.client.runs.getRunEvaluationSample(runId, { signal });
  }

  getRunInspection(runId: string, signal: AbortSignal) {
    return this.client.runs.getRunInspection(runId, { signal });
  }

  async getConversationRun(runId: string, signal?: AbortSignal): Promise<RunDto> {
    return this.client.runs.getRun(runId, { signal });
  }

  async findLatestActiveRun(
    conversationId: string,
    options: FindLatestActiveRunOptions = {},
  ): Promise<RunDto | null> {
    const runs = await this.client.runs.listRuns(conversationId, {
      limit: 10,
      ...(options.signal ? { signal: options.signal } : {}),
    });

    return runs.find((run) => run.status === 'queued' || run.status === 'running') ?? null;
  }

  async cancelRun(runId: string, options: CancelRunOptions = {}): Promise<CancelRunResponse> {
    const response = await this.client.runs.cancelRun(runId, {
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const cancellationResponse = response as { runId?: unknown; status: string };
    if (cancellationResponse.status === 'cancelled') this.report({ runId, state: 'cancelled' });

    return {
      runId: typeof cancellationResponse.runId === 'string' ? cancellationResponse.runId : runId,
      status: cancellationResponse.status === 'cancelled' ? 'cancelled' : 'cancelling',
    };
  }

  private async measureDecision(runId: string, approvalId: string, decide: () => Promise<unknown>) {
    const discard = this.experience.decision(runId, approvalId);
    try {
      await decide();
    } catch (error) {
      discard();
      throw error;
    }
  }

  async approveRunApproval(runId: string, approvalRequestId: string, options: CancelRunOptions = {}): Promise<void> {
    await this.measureDecision(runId, approvalRequestId, () => this.client.runs.approveRunApproval(runId, approvalRequestId, {
      ...(options.signal ? { signal: options.signal } : {}),
    }));
  }

  async rejectRunApproval(runId: string, approvalRequestId: string, options: CancelRunOptions = {}): Promise<void> {
    await this.measureDecision(runId, approvalRequestId, () => this.client.runs.rejectRunApproval(runId, approvalRequestId, {
      ...(options.signal ? { signal: options.signal } : {}),
    }));
  }

  private observeRecovery(snapshot: RunRecoveryResponse) {
    if (snapshot.status === 'completed') {
      this.experience.completed(snapshot.runId, snapshot.resultMessageId);
    } else if (snapshot.pendingApproval) {
      this.experience.approvalReceived(snapshot.pendingApproval.approvalRequestId, snapshot.runId);
    } else if (snapshot.status === 'running' && !INACTIVE_RUN_DETAILS.has(snapshot.statusDetail ?? '')) {
      this.experience.resumed(snapshot.runId);
    }
  }

  async recoverRun(runId: string, options: RecoverRunOptions = {}): Promise<RecoverRunResponse> {
    const snapshot = await this.client.runs.getRunRecovery(runId, {
      ...(options.signal ? { signal: options.signal } : {}),
    });
    this.observeRecovery(snapshot);
    if (snapshot.status === 'completed' || snapshot.status === 'cancelled' || snapshot.status === 'failed')
      this.report({ runId: snapshot.runId, state: snapshot.status });
    const run: RunDto = {
      id: snapshot.runId,
      conversationId: snapshot.conversationId,
      status: snapshot.status,
      statusDetail: snapshot.statusDetail ?? null,
      resultMessageId: snapshot.resultMessageId ?? null,
      errorMessage: snapshot.errorMessage ?? null,
      errorCode: snapshot.errorCode ?? null,
      errorRetryable: snapshot.errorRetryable ?? null,
    };

    if (snapshot.status === 'queued' || snapshot.status === 'running') {
      return {
        run,
        snapshot,
        result: null,
        finalStatus: snapshot.status,
      };
    }

    try {
      const result = snapshot.status === 'completed' || snapshot.resultMessageId
        ? await this.getRunResultWithRetry(runId, options.signal)
        : await this.client.runs.getRunResult(runId, {
          ...(options.signal ? { signal: options.signal } : {}),
        });

      if (!result)
        throw new Error('Run result is temporarily unavailable');

      return {
        run,
        snapshot,
        result: result as RunResultResponse & { errorMessage?: string | null },
        finalStatus: snapshot.status,
      };
    } catch (error) {
      if (this.isAbortError(error) || options.signal?.aborted)
        throw error;

      if (snapshot.status === 'completed') {
        throw error;
      }

      return {
        run,
        snapshot,
        result: {
          runId,
          status: snapshot.status,
          message: null,
          errorMessage: snapshot.errorMessage ?? null,
          errorCode: snapshot.errorCode ?? null,
          errorRetryable: snapshot.errorRetryable ?? null,
        },
        finalStatus: snapshot.status,
      };
    }
  }

  async sendMessageWithRunStream(
    userMessage: string,
    conversationId: string,
    options: SendRunChatMessageOptions = {},
    handlers: RunChatStreamHandlers = {},
  ): Promise<RunChatStreamResponse> {
    // Only a continuous subscription may authorize this turn. A new listener
    // can still display local progress through the normal pending Run state.
    const sentAt = performance.now();
    const recipients = new Set(this.observers);
    const run = await this.client.runs.createRun({
      conversationId,
      content: this.buildContent(userMessage, options.images, options.imageMediaIds, Boolean(options.imageEditSelection)),
      ...(options.fastMode && { fastMode: true }),
      ...(options.audioUnderstanding && { audioUnderstanding: options.audioUnderstanding }),
      ...(options.videoUnderstanding ? { videoUnderstanding: options.videoUnderstanding } : {}),
      ...(options.imageEditSelection ? { imageEditSelection: options.imageEditSelection } : {}),
      ...(options.computerId ? { computerId: options.computerId, execution: { durable: true },
        ...(options.workspaceId ? { workspaceIds: [options.workspaceId] } : {}) } : {}),
      ...(options.model ? { model: options.model } : {}),
      ...(options.settings ? { settings: options.settings } : {}),
      ...(options.instructions ? { instructions: options.instructions } : {}),
      ...(options.tools ? { tools: this.buildToolReferences(options.tools) } : {}),
      ...(typeof options.providerStreamingEnabled === 'boolean'
        ? { providerStreamingEnabled: options.providerStreamingEnabled }
        : {}),
    });

    this.experience.start(run.runId, ['first_activity', 'first_text', 'final_render'], sentAt);
    await handlers.onRunCreated?.(run.runId, conversationId, run.triggerMessageId);
    this.report({ runId: run.runId, conversationId, state: 'started', hasText: !!userMessage.trim(),
      ...(options.companion && { companion: options.companion }) }, recipients);

    const stream = await this.streamRunWithFallback(run.runId, handlers)
      .finally(() => this.paused.delete(run.runId));

    let result: RunResultResponse | null = null;
    let finalStatus: RunChatStreamResponse['finalStatus'] = 'error';

    if (stream.terminalEvent === 'run.completed') {
      result = this.getStreamResult(run.runId, stream) ?? await this.getRunResultWithRetry(run.runId);
      finalStatus = 'completed';
      this.experience.completed(run.runId, result?.message?.id ?? stream.resultMessageId);
    } else if (stream.pendingApproval) {
      finalStatus = 'waiting_for_approval';
    } else if (stream.terminalEvent === 'run.cancelled') {
      finalStatus = 'cancelled';
    } else if (stream.terminalEvent === 'run.failed') {
      finalStatus = 'failed';
    }

    if (finalStatus !== 'waiting_for_approval' && finalStatus !== 'error')
      this.report({ runId: run.runId, state: finalStatus });

    if (stream.resultMessageId && ['failed', 'cancelled', 'error'].includes(finalStatus)) {
      result = await this.getRunResultWithRetry(run.runId);
    }

    if (!result?.message && finalStatus !== 'waiting_for_approval') {
      await this.hydrateRetainedContent(run.runId, stream);
    }

    const content: MessageContentItem[] = Array.isArray(result?.message?.content)
      ? (result.message.content as RunChatMessageContent[])
      : stream.retainedContent.length > 0
        ? this.appendFallbackText(stream.retainedContent, stream.assistantText)
        : finalStatus === 'completed' && stream.assistantText.trim().length > 0
          // Only used when /result has no canonical content. The stream accumulator is a single assistant text channel,
          // so synthesize the same first text item ID the backend uses for unsegmented assistant text.
          ? [{ type: 'text' as const, contentItemId: 'gaia_text_1', text: stream.assistantText }]
          : [];

    return {
      runId: run.runId,
      ...getSavedMessageMetadata(reconcileSavedMessageMetadata(stream, stream.resultMessageId, result?.message, result?.message?.id)),
      conversationId,
      resultMessageId: result?.message?.id ?? stream.resultMessageId ?? null,
      content,
      text: this.extractTextContent(content) || stream.assistantText
        || (finalStatus === 'completed' ? 'No assistant message returned.' : ''),
      reasoningText: stream.reasoningText,
      finalStatus,
      result,
      terminalPayload: stream.terminalPayload,
      pendingApproval: stream.pendingApproval,
    };
  }

  async continueRunFromRecovery(
    snapshot: RunRecoveryResponse,
    handlers: RunChatStreamHandlers = {},
    options: ContinueRecoveredRunOptions = {},
  ): Promise<RunChatStreamResponse> {
    this.reconcilePause(snapshot.runId, snapshot, true);
    const stream = await this.streamRunWithFallback(snapshot.runId, handlers, {
      after: snapshot.latestSequence,
      signal: options.signal,
      seedAssistantText: this.extractTextContent(snapshot.partialMessage?.contentItems ?? []),
      seedResultMessageId: snapshot.resultMessageId ?? snapshot.partialMessage?.messageId ?? null,
      seedPendingApproval: snapshot.pendingApproval ?? undefined,
      seedContent: snapshot.partialMessage?.contentItems ?? [],
      seedMetadata: getRecoverySnapshotMetadata(snapshot),
    }).finally(() => this.paused.delete(snapshot.runId));

    let result: RunResultResponse | null = null;
    let finalStatus: RunChatStreamResponse['finalStatus'] = 'error';

    if (stream.terminalEvent === 'run.completed') {
      result = this.getStreamResult(snapshot.runId, stream) ?? await this.getRunResultWithRetry(snapshot.runId, options.signal);
      finalStatus = 'completed';
      this.experience.completed(snapshot.runId, result?.message?.id ?? stream.resultMessageId);
    } else if (stream.pendingApproval) {
      finalStatus = 'waiting_for_approval';
    } else if (stream.terminalEvent === 'run.cancelled') {
      finalStatus = 'cancelled';
    } else if (stream.terminalEvent === 'run.failed') {
      finalStatus = 'failed';
    }

    if (finalStatus !== 'waiting_for_approval' && finalStatus !== 'error')
      this.report({ runId: snapshot.runId, state: finalStatus });

    if (stream.resultMessageId && ['failed', 'cancelled', 'error'].includes(finalStatus)) {
      result = await this.getRunResultWithRetry(snapshot.runId, options.signal);
    }

    if (!result?.message && finalStatus !== 'waiting_for_approval') {
      await this.hydrateRetainedContent(snapshot.runId, stream, options.signal);
    }

    const fallbackContent = this.appendFallbackText(stream.retainedContent, stream.assistantText);

    const content = Array.isArray(result?.message?.content)
      ? (result.message.content as RunChatMessageContent[])
      : ['completed', 'failed', 'cancelled', 'error'].includes(finalStatus) && fallbackContent.length > 0
        ? fallbackContent
        : [];

    return {
      runId: snapshot.runId,
      ...getSavedMessageMetadata(reconcileSavedMessageMetadata(stream, stream.resultMessageId, result?.message, result?.message?.id)),
      conversationId: snapshot.conversationId,
      resultMessageId: result?.message?.id ?? stream.resultMessageId ?? null,
      content,
      text: this.extractTextContent(content) || stream.assistantText
        || (finalStatus === 'completed' ? 'No assistant message returned.' : ''),
      reasoningText: stream.reasoningText,
      finalStatus,
      result,
      terminalPayload: stream.terminalPayload,
      pendingApproval: stream.pendingApproval,
    };
  }

  async waitForTerminalRun(
    runId: string,
    options: WaitForTerminalRunOptions = {},
  ): Promise<TerminalRunState> {
    const run = await this.client.runs.pollRunUntilTerminal(
      runId,
      {
        intervalMs: POLLING_INTERVAL_MS,
      },
      {
        ...(options.signal ? { signal: options.signal } : {}),
      },
    );

    if (run.status === 'completed') {
      const result = await this.getRunResultWithRetry(runId, options.signal);

      return {
        run,
        result,
        finalStatus: 'completed',
      };
    }

    if (run.status === 'cancelled' || run.status === 'failed') {
      const savedResult = run.resultMessageId ? await this.getRunResultWithRetry(runId, options.signal) : null;

      return {
        run,
        result: savedResult ?? {
          runId,
          status: run.status,
          message: null,
          errorMessage: run.errorMessage ?? null,
          errorCode: run.errorCode ?? null,
          errorRetryable: run.errorRetryable ?? null,
        },
        finalStatus: run.status,
      };
    }

    throw new Error(`Expected terminal run status for ${runId}, received ${run.status}`);
  }

  private async streamRunWithFallback(
    runId: string,
    handlers: RunChatStreamHandlers,
    options: {
      after?: number;
      signal?: AbortSignal;
      seedAssistantText?: string;
      seedResultMessageId?: string | null;
      seedPendingApproval?: PendingRunApproval;
      seedContent?: MessageContentItem[];
      seedMetadata?: Pick<MessageRecord, 'conversationSources' | 'webSources' | 'voice'>;
    } = {},
  ): Promise<RunStreamAccumulator> {
    const accumulator: RunStreamAccumulator = {
      ...options.seedMetadata,
      lastSequence: options.after,
      resultMessageId: options.seedResultMessageId ?? null,
      assistantText: options.seedAssistantText ?? '',
      reasoningText: '',
      pendingApproval: options.seedPendingApproval,
      retainedContent: this.mergeRetainedContent([], options.seedContent ?? []),
    };
    const forwardingHandlers = this.createForwardingHandlers(handlers, accumulator, runId);

    for (let attempt = 1; attempt <= SSE_MAX_RECOVERY_ATTEMPTS; attempt += 1) {
      try {
        const stream = await this.client.runs.streamRunEvents(runId, forwardingHandlers, {
          ...(typeof accumulator.lastSequence === 'number'
            ? { after: accumulator.lastSequence }
            : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        });

        if (!stream.terminalEvent && !stream.approvalRequired) {
          accumulator.lastSequence = stream.lastSequence ?? accumulator.lastSequence;

          const recovery = await this.client.runs.getRunRecovery(runId, {
            ...(options.signal ? { signal: options.signal } : {}),
          });

          this.observeRecovery(recovery);
          this.reconcilePause(runId, recovery);
          this.mergeRecoveryContent(accumulator, recovery);

          accumulator.pendingApproval = recovery.pendingApproval ?? undefined;

          if (recovery.pendingApproval) {
            await handlers.onApprovalRequired?.(recovery.pendingApproval, recovery.pendingApproval, recovery.latestSequence);
          } else {
            const terminalEvent = this.mapRunStatusToTerminalEvent(recovery.status);

            if (!terminalEvent) {
              throw new Error('Run event stream ended before approval or terminal state');
            }

            return {
              ...accumulator,
              terminalEvent,
              terminalPayload: recovery,
              pendingApproval: undefined,
            };
          }
        }

        const terminalPayload = stream.terminalPayload ?? accumulator.terminalPayload;

        if (stream.terminalEvent) {
          this.updateSavedMessageMetadata(accumulator, terminalPayload?.message?.id ?? stream.resultMessageId, terminalPayload?.message);
        }

        return {
          ...accumulator,
          lastSequence: stream.lastSequence ?? accumulator.lastSequence,
          assistantText: accumulator.assistantText || stream.assistantText || '',
          reasoningText: stream.reasoningText || accumulator.reasoningText,
          terminalEvent: stream.terminalEvent,
          terminalPayload,
          pendingApproval: stream.terminalEvent ? undefined : stream.approvalRequired ?? accumulator.pendingApproval,
        };
      } catch (error) {
        if (this.isAbortError(error) || options.signal?.aborted) {
          throw error;
        }

        const run = await this.tryGetRun(runId, options.signal);
        if (run) this.reconcilePause(runId, run);

        if (run?.status === 'completed' || run?.status === 'cancelled' || run?.status === 'failed') {
          this.updateSavedMessageMetadata(accumulator, run.resultMessageId);

          return {
            ...accumulator,
            terminalEvent: this.mapRunStatusToTerminalEvent(run.status),
            terminalPayload: run,
            pendingApproval: undefined,
          };
        }

        if (attempt < SSE_MAX_RECOVERY_ATTEMPTS) {
          await this.delayBeforeNextSseAttempt(attempt);

          continue;
        }

        return await this.pollRunAfterSseFailure(runId, accumulator, error, options.signal, handlers);
      }
    }

    return await this.pollRunAfterSseFailure(runId, accumulator, undefined, options.signal, handlers);
  }

  private createForwardingHandlers(
    handlers: RunChatStreamHandlers,
    accumulator: RunStreamAccumulator,
    runId: string,
  ): RunChatStreamHandlers {
    let last: RunProgress['state'] = 'working';
    const progress = (state: 'responding' | 'working' | 'researching' | 'tool') => {
      if (state === last && !this.paused.has(runId)) return;
      last = state;
      this.report({ runId, state });
    };
    return {
      onEvent: async (event, data, sequence) => {
        if (event === 'message.delta' || event === 'run.completed' || event === 'tool_call' || event === 'message.completed')
          this.experience.resumed(runId);
        if (event === 'run.waiting_for_budget' || event === 'run.recovery_required') {
          this.report({ runId, state: event === 'run.waiting_for_budget' ? 'waiting_for_budget' : 'waiting_for_recovery' });
        } else if (this.paused.has(runId) && (event.startsWith('message.') || event === 'tool_call' || event === 'approval.required')) {
          // The server keeps the same stream open across a manual resume.
          progress('working');
        }
        if (event.startsWith('subagent.') && typeof window !== 'undefined') {
          window.dispatchEvent(new Event(SUBAGENT_ACTIVITY_EVENT));
        }

        accumulator.lastSequence = sequence ?? accumulator.lastSequence;

        await handlers.onEvent?.(event, data, sequence);
      },
      onMessageDelta: async (delta, data, sequence) => {
        if (delta) progress('responding');
        accumulator.lastSequence = sequence ?? accumulator.lastSequence;

        if (sequence === undefined || sequence > (accumulator.retainedSequence ?? -1)) {
          this.appendContentDelta(accumulator, 'text', delta, data?.contentItemId);
        }

        accumulator.assistantText = this.extractTextContent(accumulator.retainedContent);

        await handlers.onMessageDelta?.(delta, data, sequence);
      },
      onReasoningDelta: async (delta, data, sequence) => {
        accumulator.lastSequence = sequence ?? accumulator.lastSequence;

        if (sequence === undefined || sequence > (accumulator.retainedSequence ?? -1)) {
          this.appendContentDelta(accumulator, 'reasoning_text', delta, data?.contentItemId);
        }

        accumulator.reasoningText += delta;

        await handlers.onReasoningDelta?.(delta, data, sequence);
      },
      onReasoningDone: async (text, data, sequence) => {
        accumulator.lastSequence = sequence ?? accumulator.lastSequence;

        await handlers.onReasoningDone?.(text, data, sequence);
      },
      onIntermediateMessageDelta: async (delta, data, sequence) => {
        accumulator.lastSequence = sequence ?? accumulator.lastSequence;

        await handlers.onIntermediateMessageDelta?.(delta, data, sequence);
      },
      onToolInvocationUpdated: async (toolInvocation, data, sequence) => {
        if (toolInvocation.type === 'tool_invocation') {
          const activity = toolActivity(toolInvocation);
          if (activity === 'researching' || activity === 'tool') progress(activity);
          else if (last === 'researching' || last === 'tool') progress('working');
        }
        accumulator.lastSequence = sequence ?? accumulator.lastSequence;
        accumulator.retainedContent = this.mergeRetainedContent(accumulator.retainedContent, [toolInvocation]);

        await handlers.onToolInvocationUpdated?.(toolInvocation, data, sequence);
      },
      onToolCall: async (toolName, data, sequence) => {
        accumulator.lastSequence = sequence ?? accumulator.lastSequence;

        await handlers.onToolCall?.(toolName, data, sequence);
      },
      onMessageCompleted: async (data, sequence) => {
        accumulator.lastSequence = sequence ?? accumulator.lastSequence;

        if (sequence === undefined || sequence > (accumulator.retainedSequence ?? -1)) {
          this.updateSavedMessageMetadata(accumulator, data?.message?.id, data?.message);
        }

        if (Array.isArray(data?.message?.content)) {
          accumulator.retainedContent = this.mergeRetainedContent(
            accumulator.retainedContent,
            data.message.content,
            sequence !== undefined && sequence <= (accumulator.retainedSequence ?? -1)
          );
          accumulator.assistantText = this.extractTextContent(accumulator.retainedContent);
        }

        await handlers.onMessageCompleted?.(data, sequence);
      },
      onIntermediateMessageCompleted: async (data, sequence) => {
        accumulator.lastSequence = sequence ?? accumulator.lastSequence;

        await handlers.onIntermediateMessageCompleted?.(data, sequence);
      },
      onApprovalRequired: async (approval, data, sequence) => {
        accumulator.lastSequence = sequence ?? accumulator.lastSequence;
        this.experience.approvalReceived(approval.approvalRequestId, runId);
        accumulator.pendingApproval = approval;

        await handlers.onApprovalRequired?.(approval, data, sequence);
      },
      onApprovalApproved: async (data, sequence) => {
        accumulator.lastSequence = sequence ?? accumulator.lastSequence;

        if (accumulator.pendingApproval?.approvalRequestId === data?.approvalRequestId) {
          accumulator.pendingApproval = undefined;
        }

        await handlers.onApprovalApproved?.(data, sequence);
      },
      onApprovalRejected: async (data, sequence) => {
        accumulator.lastSequence = sequence ?? accumulator.lastSequence;

        if (accumulator.pendingApproval?.approvalRequestId === data?.approvalRequestId) {
          accumulator.pendingApproval = undefined;
        }

        await handlers.onApprovalRejected?.(data, sequence);
      },
      onRunCompleted: async (data, sequence) => {
        accumulator.lastSequence = sequence ?? accumulator.lastSequence;
        this.updateSavedMessageMetadata(accumulator, data?.message?.id ?? data?.resultMessageId, data?.message);

        if (Array.isArray(data?.message?.content)) {
          accumulator.retainedContent = data.message.content;
          accumulator.assistantText = this.extractTextContent(data.message.content);
        }

        this.experience.completed(runId, accumulator.resultMessageId);
        accumulator.terminalEvent = 'run.completed';
        accumulator.terminalPayload = data;

        await handlers.onRunCompleted?.(data, sequence);
      },
      onRunCancelled: async (data, sequence) => {
        accumulator.lastSequence = sequence ?? accumulator.lastSequence;
        this.updateSavedMessageMetadata(accumulator, data?.resultMessageId);
        accumulator.terminalEvent = 'run.cancelled';
        accumulator.terminalPayload = data;

        // The caller can clear its pending entry synchronously in this handler.
        this.report({ runId, state: 'cancelled' });
        await handlers.onRunCancelled?.(data, sequence);
      },
      onError: async (data, sequence) => {
        accumulator.lastSequence = sequence ?? accumulator.lastSequence;
        this.updateSavedMessageMetadata(accumulator, data?.resultMessageId);
        accumulator.terminalEvent = data?.runId ? 'run.failed' : 'error';
        accumulator.terminalPayload = data;

        if (data?.runId === runId) this.report({ runId, state: 'failed' });
        await handlers.onError?.(data, sequence);
      },
    };
  }

  private async pollRunAfterSseFailure(
    runId: string,
    accumulator: RunStreamAccumulator,
    streamError?: unknown,
    signal?: AbortSignal,
    handlers: RunChatStreamHandlers = {},
  ): Promise<RunStreamAccumulator> {
    const recovery = await this.pollRunRecoveryUntilSettled(runId, signal, handlers);

    this.mergeRecoveryContent(accumulator, recovery);

    if (recovery.pendingApproval) {
      return {
        ...accumulator,
        lastSequence: Math.max(recovery.latestSequence ?? 0, accumulator.lastSequence ?? 0),
        pendingApproval: recovery.pendingApproval,
      };
    }

    return {
      ...accumulator,
      terminalEvent: this.mapRunStatusToTerminalEvent(recovery.status) ?? 'error',
      pendingApproval: undefined,
      terminalPayload: streamError
        ? {
          run: recovery,
          streamError: streamError instanceof Error ? streamError.message : String(streamError),
        }
        : recovery,
    };
  }

  async answerVoiceClarification(
    context: NonNullable<RunRecoveryResponse['voiceContext']>,
    text: string,
    commandId: string,
    options: CancelRunOptions = {}
  ): Promise<void> {
    await this.client.runs.answerVoiceClarification(context, text, commandId, options);
  }

  private async pollRunRecoveryUntilSettled(
    runId: string,
    signal: AbortSignal | undefined,
    handlers: RunChatStreamHandlers,
  ): Promise<RunRecoveryResponse> {
    while (true) {
      if (signal?.aborted)
        throw new DOMException('The operation was aborted.', 'AbortError');

      const recovery = await this.client.runs.getRunRecovery(runId, { ...(signal ? { signal } : {}) });

      if (signal?.aborted)
        throw new DOMException('The operation was aborted.', 'AbortError');

      this.observeRecovery(recovery);
      this.reconcilePause(runId, recovery);
      for (const item of recovery.partialMessage?.contentItems ?? []) {
        if (item.type === 'tool_invocation') {
          await handlers.onToolInvocationUpdated?.(item, { toolInvocation: item }, recovery.latestSequence);
        }
      }

      if (recovery.pendingApproval || this.mapRunStatusToTerminalEvent(recovery.status))
        return recovery;

      await this.delay(POLLING_INTERVAL_MS, signal);
    }
  }

  private async tryGetRun(runId: string, signal?: AbortSignal) {
    try {
      return await this.client.runs.getRun(runId, {
        ...(signal ? { signal } : {}),
      });
    } catch {
      return null;
    }
  }

  private isAbortError(error: unknown): boolean {
    return error instanceof DOMException
      ? error.name === 'AbortError'
      : error instanceof Error && error.name === 'AbortError';
  }

  private async getRunResultWithRetry(runId: string, signal?: AbortSignal): Promise<RunResultResponse | null> {
    for (let attempt = 0; attempt <= RESULT_LOOKUP_DELAYS_MS.length; attempt += 1) {
      if (signal?.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }

      try {
        const result = await this.client.runs.getRunResult(runId, {
          ...(signal ? { signal } : {}),
        });

        if (result)
          return result;
      } catch (error) {
        if (this.isAbortError(error)) {
          throw error;
        }

      }

      const run = await this.tryGetRun(runId, signal);

      if (run && run.status !== 'completed'
        && !((run.status === 'failed' || run.status === 'cancelled') && run.resultMessageId)) {
        return null;
      }

      const delayMs = RESULT_LOOKUP_DELAYS_MS[attempt];

      if (typeof delayMs !== 'number')
        return null;

      await this.delay(delayMs, signal);
    }

    return null;
  }

  private mergeRetainedContent(
    existing: MessageContentItem[],
    incoming: MessageContentItem[],
    preserveExistingText = false
  ): MessageContentItem[] {
    const result = [...existing];
    const anonymousOrdinals = new Map<string, number>();

    for (const item of incoming) {
      if (!item?.type)
        continue;

      const isAnonymousText = ['text', 'reasoning_text', 'intermediate_text'].includes(item.type) && !item.contentItemId;
      const ordinal = anonymousOrdinals.get(item.type) ?? 0;

      if (isAnonymousText)
        anonymousOrdinals.set(item.type, ordinal + 1);

      const index = isAnonymousText
        ? result.map((previous, index) => ({ previous, index }))
          .filter(({ previous }) => previous.type === item.type && !previous.contentItemId)[ordinal]?.index ?? -1
        : result.findIndex(previous => previous.type === item.type && (
          (item.contentItemId && previous.contentItemId === item.contentItemId)
          || (item.type === 'tool_invocation' && previous.type === 'tool_invocation' && item.toolInvocationId
            && previous.toolInvocationId === item.toolInvocationId)
          || (item.type === 'image' && previous.type === 'image' && item.mediaId && previous.mediaId === item.mediaId)
        ));
      const previous = result[index];

      if (index < 0)
        result.push(item);
      else if (previous.type === 'tool_invocation' && item.type === 'tool_invocation')
        result[index] = mergeToolInvocation(previous, item);
      else if (!preserveExistingText || !['text', 'reasoning_text', 'intermediate_text'].includes(item.type))
        result[index] = item;
    }

    return result;
  }

  private appendContentDelta(
    accumulator: RunStreamAccumulator,
    type: 'text' | 'reasoning_text',
    delta: string,
    contentItemId?: string
  ): void {
    const index = contentItemId
      ? accumulator.retainedContent.findIndex(item => item.type === type && item.contentItemId === contentItemId)
      : accumulator.retainedContent.map(item => item.type).lastIndexOf(type);

    if (index >= 0) {
      const item = accumulator.retainedContent[index];

      if (item.type === 'text' || item.type === 'reasoning_text') {
        accumulator.retainedContent[index] = { ...item, text: (item.text ?? '') + delta };
      }
    } else {
      accumulator.retainedContent.push({ type, contentItemId: contentItemId ?? (type === 'text' ? 'gaia_text_1' : 'gaia_reasoning_1'), text: delta });
    }
  }

  private updateSavedMessageMetadata(
    accumulator: RunStreamAccumulator,
    messageId?: string | null,
    metadata?: Pick<MessageRecord, 'conversationSources' | 'webSources' | 'voice'> | null,
  ): void {
    Object.assign(accumulator, reconcileSavedMessageMetadata(accumulator, accumulator.resultMessageId, metadata, messageId));
    accumulator.resultMessageId = messageId ?? accumulator.resultMessageId;
  }

  private mergeRecoveryContent(accumulator: RunStreamAccumulator, recovery: RunRecoveryResponse): void {
    const older = typeof recovery.latestSequence === 'number'
      && recovery.latestSequence < Math.max(accumulator.lastSequence ?? 0, accumulator.retainedSequence ?? 0);

    accumulator.retainedContent = this.mergeRetainedContent(accumulator.retainedContent, recovery.partialMessage?.contentItems ?? [], older);
    accumulator.assistantText = this.extractTextContent(accumulator.retainedContent) || accumulator.assistantText;

    if (!older) {
      this.updateSavedMessageMetadata(
        accumulator,
        recovery.resultMessageId ?? recovery.partialMessage?.messageId,
        getRecoverySnapshotMetadata(recovery),
      );
    }

    // Snapshot content has not been sent to the UI handlers. Replay missed SSE events to them,
    // but do not append their text a second time to this already-hydrated fallback snapshot.
    accumulator.retainedSequence = Math.max(accumulator.retainedSequence ?? 0, recovery.latestSequence ?? 0);
  }

  private getStreamResult(runId: string, accumulator: RunStreamAccumulator): RunResultResponse | null {
    const message = accumulator.terminalPayload?.message;

    return Array.isArray(message?.content) ? { runId, status: 'completed', message } : null;
  }

  private async hydrateRetainedContent(
    runId: string,
    accumulator: RunStreamAccumulator,
    signal?: AbortSignal
  ): Promise<void> {
    if (signal?.aborted)
      throw new DOMException('The operation was aborted.', 'AbortError');

    const controller = new AbortController();

    const abort = () => controller.abort();

    signal?.addEventListener('abort', abort, { once: true });
    const timeout = window.setTimeout(abort, 10000);

    try {
      const recovery = await this.client.runs.getRunRecovery(runId, { signal: controller.signal });

      if (signal?.aborted)
        throw new DOMException('The operation was aborted.', 'AbortError');

      this.mergeRecoveryContent(accumulator, recovery);
    } catch (error) {
      if (signal?.aborted || (this.isAbortError(error) && !controller.signal.aborted))
        throw error;
      // One bounded read only; keep received output without repeating provider work.
    } finally {
      window.clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
    }
  }

  private appendFallbackText(content: MessageContentItem[], text: string): MessageContentItem[] {
    return text.trim() && !content.some(item => item.type === 'text')
      ? [...content, { type: 'text', contentItemId: 'gaia_text_1', text }]
      : content;
  }

  private mapRunStatusToTerminalEvent(status?: string): RunStreamAccumulator['terminalEvent'] {
    if (status === 'completed') {
      return 'run.completed';
    }

    if (status === 'cancelled') {
      return 'run.cancelled';
    }

    if (status === 'failed') {
      return 'run.failed';
    }

    return undefined;
  }

  private async delayBeforeNextSseAttempt(attempt: number): Promise<void> {
    const delayMs = SSE_RECOVERY_DELAYS_MS[Math.min(attempt - 1, SSE_RECOVERY_DELAYS_MS.length - 1)];

    await this.delay(delayMs);
  }

  private async delay(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }

    await new Promise<void>((resolve, reject) => {
      const timeoutId = window.setTimeout(() => {
        signal?.removeEventListener('abort', handleAbort);
        resolve();
      }, ms);

      const handleAbort = () => {
        window.clearTimeout(timeoutId);
        signal?.removeEventListener('abort', handleAbort);
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      };

      signal?.addEventListener('abort', handleAbort, { once: true });
    });
  }

  private buildContent(
    userMessage: string,
    images?: Array<{ type: string; data: string; mediaId?: string; urlExpiresAt?: string }>,
    imageMediaIds?: string[],
    savedImagesFirst = false,
  ): MessageContentInput[] {
    const uploads = (images ?? []).map(file => file.mediaId
      ? { type: chatAttachmentKind(file.type), mediaId: file.mediaId }
      : { type: chatAttachmentKind(file.type), url: file.data });
    const saved = [...new Set(imageMediaIds ?? [])].map(mediaId => ({ type: 'image' as const, mediaId }));
    return [
      { type: 'text', text: userMessage },
      ...(savedImagesFirst ? [...saved, ...uploads] : [...uploads, ...saved]),
    ];
  }

  private buildToolReferences(tools: string[]): ToolReference[] {
    return tools.map((toolName) => ({ name: toolName }));
  }

  private extractTextContent(content: Array<{ type: string; text?: string }>): string {
    return content
      .filter((item) => item.type === 'text')
      .map((item) => item.text)
      .join('\n');
  }
}
