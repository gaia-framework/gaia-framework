import { isClientVideoCall, type OpenAIConversationMedia } from '../../ai/llm/providers/openai/responses/OpenAIConversationMedia.js';
import { resumedVoiceAnswer, voiceProposedFunctionCall } from '../../ai/llm/providers/openai/responses/VoiceProposedFunctionCall.js';
import { OrdinaryVoiceReceiptTurn } from '../../ai/llm/providers/openai/responses/OrdinaryVoiceReceiptTurn.js';
import { getToolRoundBudget } from '../../../domain/services/runs/ToolRoundBudget.js';
import { openContextManagedStream } from '../../ai/llm/execution/ContextOverflowRecovery.js';
import { responseUsage } from './ProviderRequestUsage.js';
import type { RunContextAdapter } from '../../../domain/ports/ai/llm/RunContextAdapter.js';
import { assertResponsesExecutionBinding, createResponsesExecutionBinding, responsesContinuationProtection } from '../../ai/llm/context/OpenAIResponsesTransportIdentity.js';
import type { OpenAIApprovalContinuationDiagnosticContext } from "../../ai/llm/providers/openai/responses/diagnostics/OpenAIApprovalContinuationDiagnostics.js";
import { buildOpenAIApprovalContinuationContext } from "../../ai/llm/providers/openai/responses/approval/OpenAIApprovalContinuationContext.js";
import { measureLatency, observeResponseStream } from '../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { inject } from "inversify";
import { settleToolBatch } from '../../ai/tools/executors/SettleToolBatch.js';
import { LLMSettings } from "../../../domain/models/llms/LLMSettings.js";
import {
  ApprovalRequiredEvent,
  LLMExecutionEvent,
  MessageEvent,
} from "../../../domain/models/messages/MessageEvent.js";
import CoreTypes from "../../di/types.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { ConfigService } from "@gaia-framework/config";
import OpenAI from "openai";
import { DefaultToolExecutor } from "../../ai/tools/executors/DefaultToolExecutor.js";
import { RunApprovalCheckpoint, RunApprovalJsonValue, type RunApprovalProviderContinuationBinding } from "../../../domain/models/runs/RunApproval.js";
import { RunApprovalService } from "../../../domain/services/runs/RunApprovalService.js";
import {
  isOperationCancelledError,
  OperationCancelledError,
} from "../../../domain/errors/OperationCancelledError.js";
import { AIExecutionFailure, classifyAIExecutionFailure, createAIExecutionFailure } from "../../../domain/errors/AIExecutionFailure.js";
import { OpenAIApprovalToolExecutionService } from "../../ai/llm/providers/openai/responses/approval/OpenAIApprovalToolExecutionService.js";
import { ToolInvocationService } from "../../../domain/services/tools/ToolInvocationService.js";
import {
  NOOP_RUN_STREAM_OBSERVABILITY_RECORDER,
  RunStreamObservabilityRecorder,
} from "../../../domain/services/runs/RunStreamObservabilityRecorder.js";
import type { LLMResponseOptions } from "../../../domain/ports/ai/llm/LLMProvider.js";
import { ContentItem, Message, MessageContentInput, ToolInvocationContentItem } from "../../../domain/models/messages/Message.js";
import { mergeAssistantDisplayContentPrefix, upsertAssistantDisplayContentItems } from "../../../domain/models/messages/ContentItemGuards.js";
import { formatOpenAIResponsesFunctionCallOutput } from "../../ai/llm/providers/openai/responses/OpenAIResponsesToolOutputFormatter.js";
import {
  EasyInputMessage,
  ResponseFunctionToolCall,
  ResponseInput,
  ResponseInputItem,
  ResponseOutputMessage,
  ResponseOutputItem,
  ResponseOutputText,
  ResponseReasoningSummaryTextDoneEvent,
} from "openai/resources/responses/responses.js";
import {
  decodeOpenAIResponsesCheckpointItems,
  toOpenAIResponsesInputItems,
} from "../../ai/llm/providers/openai/responses/OpenAIResponsesCheckpointCodec.js";
import { ToolExecutionContext } from "../../../domain/models/tools/ToolExecutionContext.js";
import { createToolExecutionContext } from "../../../domain/services/tools/ToolExecutionContextPolicy.js";
import { LLMResponseIncompleteError } from "../../../domain/errors/LLMResponseIncompleteError.js";
import { VoiceContextSuspended } from "../../../domain/errors/VoiceContextSuspended.js";
import { SubagentWaitSuspended } from "../../../domain/errors/SubagentWaitSuspended.js";
import { ToolReference } from "../../../domain/models/tools/ToolReference.js";
import {
  sanitizedToolFailureCategory,
  sanitizedToolName,
  TOOL_CORRECTION_INSTRUCTION,
  toModelVisibleToolFailure,
} from "../../ai/tools/executors/ToolExecutionFailure.js";

type ResponsesApiToolCall = ResponseFunctionToolCall;

type BufferedDeltaEvent = MessageEvent & {
  readonly type: "message.delta" | "message.intermediate.delta" | "message.reasoning_text.delta";
  readonly delta: string;
};

type ToolCallExecutionRecord = {
  providerCallId: string;
  functionName: string;
  rawArguments: RunApprovalJsonValue;
  status: 'completed' | 'failed';
  rawResult: RunApprovalJsonValue;
};

interface StreamState {
  reconcileCompletedText?: boolean;
  ordinaryVoiceReceiptTurn?: OrdinaryVoiceReceiptTurn;
  otherReceiptOutput?: boolean;
  fullContent: string;
  finalResponse?: OpenAI.Responses.Response;
  outputItems: Record<string, {
    phase?: string;
    text: string;
    contentItemId?: string;
    item?: any
  }>;
  completedMessageItems: ResponseOutputItem[];
  reasoningContentItemIds: Record<string, string>;
  displayContentPrefix: ContentItem[];
  usedContentItemIds: Set<string>;
  toolCalls: ResponsesApiToolCall[];
  textContentItemId: string;
  nextReasoningContentItemIndex: number;
  nextIntermediateContentItemIndex: number;
  runId?: string;
  userId?: string;
  conversationId?: string | null;
  sequence_number: number;
  streamStartedAt: number;
  lastProviderEventAt?: number;
}

export interface GetResponseStreamParams {
  ordinaryVoiceReceiptTurn?: OrdinaryVoiceReceiptTurn;
  messages: ResponseInput;
  model: string;
  tools?: ToolReference[] | null;
  instructions?: string | null;
  settings?: LLMSettings | null;
  userId: string;
  conversationId?: string | null;
  runId?: string;
  approvalResumeCheckpoint?: RunApprovalCheckpoint | null;
  assistantContentPrefix?: ContentItem[];
  abortSignal?: AbortSignal | null;
  toolExecutionContext?: ToolExecutionContext;
  outputFormat?: "json_object";
  outputSchema?: NonNullable<LLMResponseOptions['outputSchema']>;
  requireCompleteOutput?: boolean;
  beforeFinalCandidate?: NonNullable<LLMResponseOptions['beforeFinalCandidate']>;
}

export interface GetResponseStreamOptions {
  media?: OpenAIConversationMedia;
  /** Use terminal output as the authoritative final answer when deltas can be omitted. */
  reconcileCompletedText?: boolean;
  replayOutput?: (output: ResponseOutputItem[]) => ResponseInputItem[];
  replayToolTurn?: (output: ResponseOutputItem[], calls: ResponsesApiToolCall[]) => ResponseInputItem[];
  contextAdapter?: RunContextAdapter<ResponseInputItem>;
  normalizeError?: (error: unknown) => Error;
  apiKey?: string;
  baseUrl?: string;
  signal?: AbortSignal | null;
}

function replayStreamedToolTurn(state: StreamState, options?: GetResponseStreamOptions): ResponseInputItem[] {
  const output = state.finalResponse?.output;
  if (output && options?.replayToolTurn) {
    return options.replayToolTurn(output, state.toolCalls);
  }

  const history = output && options?.replayOutput
    ? options.replayOutput(output.filter(item => item.type !== 'function_call'))
    : toOpenAIResponsesInputItems(state.completedMessageItems);

  return [...history, ...state.toolCalls];
}

export type CreateResponsesStreamFn = (
  params: GetResponseStreamParams,
  options?: GetResponseStreamOptions,
  diagnosticContext?: OpenAIApprovalContinuationDiagnosticContext,
) => Promise<AsyncIterable<OpenAI.Responses.ResponseStreamEvent>>;

/**
 * Service for orchestrating streaming chat responses using the OpenAI Responses API format.
 *
 * This service is compatible with any provider that implements the OpenAI Responses API,
 * such as OpenAI, Groq, or others that follow the same event structure.
 *
 * It handles streaming deltas, reasoning summaries, and canonical tool continuation turns.
 */
export class ResponsesApiStreamService {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ToolExecutor) private readonly toolExecutor: DefaultToolExecutor,
    @inject(CoreTypes.RunApprovalService) private readonly runApprovalService: RunApprovalService,
    @inject(CoreTypes.ToolInvocationService) private readonly toolInvocationService: ToolInvocationService,
    @inject(CoreTypes.RunStreamObservabilityRecorder)
    private readonly streamObservabilityRecorder: RunStreamObservabilityRecorder = NOOP_RUN_STREAM_OBSERVABILITY_RECORDER,
  ) {
  }

  async *getResponseStream(
    createResponsesStream: CreateResponsesStreamFn,
    params: GetResponseStreamParams,
    options?: GetResponseStreamOptions
  ): AsyncGenerator<LLMExecutionEvent> {
    const {
      messages,
      model,
      tools,
      instructions,
      settings,
      userId,
      conversationId,
      runId,
      approvalResumeCheckpoint,
      assistantContentPrefix,
      abortSignal,
      toolExecutionContext: suppliedToolExecutionContext,
      outputFormat,
      outputSchema,
      requireCompleteOutput,
      beforeFinalCandidate,
    } = params;
    const toolExecutionContext = suppliedToolExecutionContext ?? createToolExecutionContext({
      userId,
      conversationId,
      abortSignal,
    });

    const checkCancellation = () => {
      this.throwIfAborted(abortSignal);
      this.throwIfAborted(options?.signal);
      this.throwIfAborted(toolExecutionContext.abortSignal);
    };

    if (requireCompleteOutput && (tools?.length || approvalResumeCheckpoint)) {
      throw new Error("Complete-output streaming does not support tool execution");
    }

    let sequence_number = 0;
    const baseMessageCount = toolExecutionContext.executionSession ? 0 : messages.length;
    let inputMessages = [...messages];
    let expectedApprovalContext: ResponseInputItem[] | undefined;
    const displayContentPrefix: ContentItem[] = [...(assistantContentPrefix ?? [])];
    const session = toolExecutionContext.executionSession;
    const executionBinding = session ? createResponsesExecutionBinding(model, options?.contextAdapter?.continuationIdentity) : undefined;
    const continuationProtection = executionBinding ? responsesContinuationProtection(executionBinding) : undefined;

    if (session && executionBinding) await assertResponsesExecutionBinding(session, executionBinding);

    let approvedAnswer: string | undefined;
    if (approvalResumeCheckpoint) {
      inputMessages = [
        ...(approvalResumeCheckpoint.baseMessageCount === 0 && toolExecutionContext.executionSession ? [] : messages),
        ...decodeOpenAIResponsesCheckpointItems(session && continuationProtection
          ? await this.runApprovalService.resolveProviderContinuation(approvalResumeCheckpoint, continuationProtection)
          : approvalResumeCheckpoint.continuationDelta),
      ];

      const executingCheckpoint = await this.runApprovalService.markCheckpointExecuting(approvalResumeCheckpoint.id, toolExecutionContext.executionSession?.authority);

      inputMessages.push(...await this.resolveCheckpointedToolOutputs(
        executingCheckpoint,
        toolExecutionContext,
        abortSignal,
      ));

      const consumedCheckpoint = await this.runApprovalService.markCheckpointConsumed(approvalResumeCheckpoint.id, toolExecutionContext.executionSession?.authority);

      expectedApprovalContext = buildOpenAIApprovalContinuationContext(consumedCheckpoint);
      inputMessages.push(...expectedApprovalContext);

      const checkpointToolInvocations = await this.recordCheckpointTerminalToolInvocationUpdates({
        runId,
        userId,
        conversationId,
        checkpoint: consumedCheckpoint,
      });

      if (!outputSchema && !outputFormat)
        approvedAnswer = resumedVoiceAnswer(toolExecutionContext, consumedCheckpoint, checkpointToolInvocations, this.toolInvocationService);

      for (const update of checkpointToolInvocations) {
        this.upsertDisplayContentPrefix(displayContentPrefix, update);
        yield {
          event: "message.tool_invocation.updated",
          type: "message.tool_invocation.updated",
          toolInvocation: update,
          sequence_number: sequence_number++,
        };
      }
    }

    const maxToolCallIterations = this.configService.getNumber("ai.llm.options.maxToolCallIterations");
    let toolCallTurnCount = 0;
    let requestedModel = false;
    const ordinaryReceipt = OrdinaryVoiceReceiptTurn.forRequest(params, this.loggerService);
    let proposed = runId === toolExecutionContext.runId && userId === toolExecutionContext.userId
      ? voiceProposedFunctionCall(toolExecutionContext, !!approvalResumeCheckpoint) : undefined;
    const budget = getToolRoundBudget(maxToolCallIterations, toolExecutionContext);

    let reasoningContentItemIds: Record<string, string> = {};
    let usedContentItemIds = this.collectContentItemIds(displayContentPrefix);
    let nextReasoningContentItemIndex = displayContentPrefix.filter((item) => item.type === "reasoning_text").length;
    let nextIntermediateContentItemIndex = displayContentPrefix.filter((item) => item.type === "intermediate_text").length;

    try {
      let continueStreaming = true;

      while (continueStreaming) {
        checkCancellation();

        // A final-candidate policy can still request another provider turn.
        if (session && executionBinding && (!approvedAnswer || beforeFinalCandidate)) {
          inputMessages = await session.prepareRequest(
            executionBinding,
            inputMessages,
            options?.contextAdapter,
          );
        }

        checkCancellation();
        const toolCalls: ResponsesApiToolCall[] = [];

        const state: StreamState = {
          reconcileCompletedText: options?.reconcileCompletedText,
          ordinaryVoiceReceiptTurn: !requestedModel && !toolCallTurnCount ? ordinaryReceipt : undefined,
          fullContent: "",
          outputItems: {},
          completedMessageItems: [],
          reasoningContentItemIds,
          displayContentPrefix,
          usedContentItemIds,
          toolCalls,
          textContentItemId: this.getTextContentItemId(displayContentPrefix),
          nextReasoningContentItemIndex,
          nextIntermediateContentItemIndex,
          runId,
          userId,
          conversationId,
          sequence_number,
          streamStartedAt: Date.now(),
        };

        const completion = new RequiredStreamCompletion(requireCompleteOutput || !!beforeFinalCandidate);
        const canAnswerWithReceipt = !!proposed && toolExecutionContext.firstToolProposal?.receiptAnswersRequest
          && !outputSchema && !outputFormat;
        if (approvedAnswer) {
          checkCancellation();
          state.fullContent = approvedAnswer;
          approvedAnswer = undefined;
        } else if (proposed) {
          toolCalls.push(proposed);
          proposed = undefined;
          const updates = await this.recordStartedToolInvocations({ toolCalls, runId, userId, conversationId });
          for (const update of updates) {
            this.upsertDisplayContentPrefix(displayContentPrefix, update);
            if (update.contentItemId) state.usedContentItemIds.add(update.contentItemId);
            yield { event: 'message.tool_invocation.updated', type: 'message.tool_invocation.updated',
              toolInvocation: update, sequence_number: state.sequence_number++ };
          }
        } else {
          if (requestedModel) await toolExecutionContext.beforeModelContinuation?.();
          else await toolExecutionContext.beforeFirstModelRequest?.();

          const stream = await openContextManagedStream(toolExecutionContext, () => observeResponseStream(this.loggerService, {
            runId,
            conversationId: conversationId ?? undefined,
            model,
            continuationIndex: toolCallTurnCount
          }, () => createResponsesStream({
            ordinaryVoiceReceiptTurn: state.ordinaryVoiceReceiptTurn,
            messages: inputMessages,
            model,
            tools,
            userId,
            instructions,
            settings,
            outputFormat,
            outputSchema,
            requireCompleteOutput,
            abortSignal,
            runId,
            conversationId,
            toolExecutionContext,
          }, options, expectedApprovalContext === undefined ? undefined : {
            expected: expectedApprovalContext,
            context: {
              runId,
              conversationId: conversationId ?? undefined,
              continuationIndex: toolCallTurnCount
            },
          })), reduced => { inputMessages = [...reduced] as ResponseInputItem[]; });

          checkCancellation();

          requestedModel = true;
          this.loggerService.debug("[ResponsesApiStreamService] Provider stream opened", {
            model,
            runId,
          });

          const bufferedEvents = new RequiredStreamEventBuffer();

          if (requireCompleteOutput) {
            const bufferedSequenceStart = state.sequence_number;

            for await (const event of stream) {
              checkCancellation();

              if (event.type === 'response.completed' || event.type === 'response.incomplete' || event.type === 'response.failed') {
                await toolExecutionContext.onModelUsage?.(responseUsage(event.response.usage));
              }

              completion.observe(event);

              const events = await this.handleStreamEvent(event, state, true, !!beforeFinalCandidate);

              for (const chatEvent of events)
                bufferedEvents.add(chatEvent);
            }

            completion.assertCompleted();

            const toolInvocations = await this.recordStartedToolInvocations({
              toolCalls: state.toolCalls,
              runId: state.runId,
              userId: state.userId,
              conversationId: state.conversationId,
            });

            for (const toolInvocation of toolInvocations) {
              this.upsertDisplayContentPrefix(state.displayContentPrefix, toolInvocation);

              if (toolInvocation.contentItemId)
                state.usedContentItemIds.add(toolInvocation.contentItemId);

              bufferedEvents.add({
                event: "message.tool_invocation.updated",
                type: "message.tool_invocation.updated",
                toolInvocation,
                sequence_number: state.sequence_number++,
              });
            }

            const completeEvents = bufferedEvents.values(bufferedSequenceStart);

            for (const chatEvent of completeEvents) {
              yield chatEvent;
            }

            state.sequence_number = bufferedSequenceStart + completeEvents.length;
          } else {
            for await (const event of stream) {
              checkCancellation();

              if (event.type === 'response.completed' || event.type === 'response.incomplete' || event.type === 'response.failed') {
                await toolExecutionContext.onModelUsage?.(responseUsage(event.response.usage));
              }

              completion.observe(event);

              const events = await this.handleStreamEvent(event, state, false, !!beforeFinalCandidate);

              for (const chatEvent of events) {
                const yieldedAt = Date.now();

                yield chatEvent;
                this.streamObservabilityRecorder.observe({
                  runId,
                  eventType: chatEvent.type || chatEvent.event || "unknown",
                  stage: "chat_event_consumed",
                  transport: "provider",
                  source: "worker",
                  durationMs: Date.now() - yieldedAt,
                  bytes: "delta" in chatEvent && typeof chatEvent.delta === "string"
                    ? Buffer.byteLength(chatEvent.delta)
                    : undefined,
                });
              }
            }

            completion.assertCompleted();
          }
        }

        sequence_number = state.sequence_number;
        reasoningContentItemIds = state.reasoningContentItemIds;
        usedContentItemIds = state.usedContentItemIds;
        nextReasoningContentItemIndex = state.nextReasoningContentItemIndex;
        nextIntermediateContentItemIndex = state.nextIntermediateContentItemIndex;

        if (beforeFinalCandidate && state.finalResponse?.output?.some(item => item.type === "message"
          && item.content.some(part => part.type === "refusal"))) {
          throw createAIExecutionFailure("provider_request_rejected");
        }

        const output = state.finalResponse?.output ?? [];
        const video = output.some(isClientVideoCall) ? options?.media : undefined;
        if (toolCalls.length > 0 || video) {
          budget.consume();
          toolCallTurnCount += 1;

          const replay = video
            ? [...toOpenAIResponsesInputItems(output), ...await video.fulfill(output, inputMessages, abortSignal ?? toolExecutionContext.abortSignal)]
            : replayStreamedToolTurn(state, options);

          if (!toolCalls.length) {
            inputMessages.push(...replay);
            continue;
          }

          const { updatedInputMessages, approvalRequired, toolCallExecutions } = await this.handleToolCallBatch({
            ordinaryVoiceReceiptTurn: state.ordinaryVoiceReceiptTurn,
            toolCalls,
            messages: [...inputMessages, ...replay],
            model,
            tools,
            instructions,
            settings,
            outputFormat,
            outputSchema,
            requireCompleteOutput,
            userId,
            conversationId,
            runId,
            toolExecutionContext,
            baseMessageCount,
            continuationProtection,
            abortSignal,
          });

          if (approvalRequired) {
            state.ordinaryVoiceReceiptTurn?.observe('approval_required');
            const updates = await this.recordApprovalToolInvocationUpdates({
              toolCalls,
              approvalRequired,
              runId,
              userId,
              conversationId,
            });

            for (const update of updates) {
              this.upsertDisplayContentPrefix(displayContentPrefix, update);
              yield {
                event: "message.tool_invocation.updated",
                type: "message.tool_invocation.updated",
                toolInvocation: update,
                sequence_number: sequence_number++,
              };
            }

            yield approvalRequired;

            return;
          }

          let confirmation: string | undefined;
          if (state.ordinaryVoiceReceiptTurn) {
            if (toolCalls.length !== 1 || toolCallExecutions.length !== 1) state.ordinaryVoiceReceiptTurn.observe('multiple_calls');
            else if (state.fullContent || state.otherReceiptOutput) state.ordinaryVoiceReceiptTurn.observe('other_output');
            else if (toolCallExecutions[0].status !== 'completed') state.ordinaryVoiceReceiptTurn.observe('execution_failed');
          }
          for (const execution of toolCallExecutions) {
            if (!runId) {
              continue;
            }

            const update = await this.toolInvocationService.updateProviderToolInvocation({
              runId,
              userId,
              conversationId,
              provider: 'openai_responses',
              providerToolCallId: execution.providerCallId,
              functionName: execution.functionName,
              rawArguments: execution.rawArguments,
              status: execution.status,
              rawResult: execution.rawResult,
            });

            if (canAnswerWithReceipt && toolCallExecutions.length === 1 && update.functionName === toolExecutionContext.firstToolProposal?.name)
              confirmation = this.toolInvocationService.readVoiceAnswer?.(update)
                ?? this.toolInvocationService.readVoiceReceipt?.(update)?.confirmation;
            if (state.ordinaryVoiceReceiptTurn && toolCalls.length === 1 && toolCallExecutions.length === 1
              && execution.status === 'completed' && !state.fullContent && !state.otherReceiptOutput)
              confirmation = state.ordinaryVoiceReceiptTurn.savedAnswer(state.finalResponse, update, this.toolInvocationService);

            this.upsertDisplayContentPrefix(displayContentPrefix, update);
            yield {
              event: "message.tool_invocation.updated",
              type: "message.tool_invocation.updated",
              toolInvocation: update,
              sequence_number: sequence_number++,
            };
          }

          inputMessages = updatedInputMessages;
          if (!confirmation) continue;

          checkCancellation();
          state.fullContent = confirmation;
        }

        // No more tool calls, yield the completed message and exit
        const hasCompletedToolResult = completion.hasCompleted && displayContentPrefix.some(
          item => item.type === "tool_invocation" && item.status === "completed",
        );

        if (state.fullContent || hasCompletedToolResult) {
          const contentParts: ContentItem[] = [...displayContentPrefix];

          if (state.fullContent) {
            contentParts.push({ type: "text", contentItemId: state.textContentItemId, text: state.fullContent });
          }

          let message: Message<MessageContentInput> = {
            content: contentParts,
            role: "assistant",
            ...(beforeFinalCandidate ? { conversationId: conversationId ?? undefined } : {}),
          };

          if (beforeFinalCandidate) {
            checkCancellation();

            const decision = await beforeFinalCandidate(message, budget.remaining);

            checkCancellation();

            if (decision.kind === "continue") {
              if (budget.remaining < 1 || !decision.instruction.trim() || decision.instruction.length > 16000)
                throw new LLMResponseIncompleteError("tool_call_limit_exceeded");

              budget.consume();
              toolCallTurnCount += 1;
              inputMessages = [
                ...inputMessages,
                ...(options?.replayOutput ?? toOpenAIResponsesInputItems)(toolCalls.length ? [] : state.finalResponse?.output ?? state.completedMessageItems),
                { role: "user", content: decision.instruction },
              ];

              continue;
            }

            message = {
              ...decision.message,
              content: mergeAssistantDisplayContentPrefix(decision.message.content, displayContentPrefix),
            };
          }

          yield {
            event: "message.completed",
            type: "message.completed",
            message,
            sequence_number: sequence_number++
          };
        }

        continueStreaming = false;
      }
    } catch (error: any) {
      if (error instanceof VoiceContextSuspended || error instanceof SubagentWaitSuspended)
        throw error;

      if (options?.normalizeError)
        throw options.normalizeError(error);

      if (error instanceof LLMResponseIncompleteError)
        throw error;

      if (error instanceof AIExecutionFailure && error.code === "provider_request_rejected")
        throw error;

      if (isOperationCancelledError(error, abortSignal)) {
        // The engine must observe revoked parent authority without a child abort signal.
        if (toolExecutionContext.subagentBudget || toolExecutionContext.subagentCoordination) throw error;

        this.loggerService.info(`OpenAI streaming cancelled: ${error.message || String(error)}`);

        return;
      }

      this.loggerService.error("Responses stream failed", {
        runId,
        model,
        continuationIndex: toolCallTurnCount,
        approvalResumed: !!approvalResumeCheckpoint,
        ...streamFailureIdentity(error),
      });

      const failure = classifyAIExecutionFailure(error);
      // Preserve safe Run failure metadata without retrying the provider stream.
      const failureEvent = {
        event: "error",
        type: "error",
        error: failure.message,
        code: failure.code,
        retryable: failure.retryable,
        category: failure.category,
        sequence_number: sequence_number
      };

      yield failureEvent;
    }
  }

  private async handleStreamEvent(
    event: OpenAI.Responses.ResponseStreamEvent,
    state: StreamState,
    deferToolInvocationPersistence = false,
    suppressFinalTextEvents = false,
  ): Promise<LLMExecutionEvent[]> {
    const events: LLMExecutionEvent[] = [];

    if (event.type === "response.completed") {
      state.finalResponse = event.response;
      if (state.reconcileCompletedText) {
        const terminalText = event.response.output
          .map(item => item.type === 'message' && item.phase !== 'commentary' ? this.extractResponseMessageText(item) : '')
          .join('');
        if (!terminalText.startsWith(state.fullContent)) {
          throw new LLMResponseIncompleteError('terminal_text_mismatch');
        }

        this.appendFinalTextDelta(state, terminalText.slice(state.fullContent.length), events, suppressFinalTextEvents);
      }
    }
    if ((event.type === 'response.output_item.added' || event.type === 'response.output_item.done')
      && event.item.type !== 'function_call' && event.item.type !== 'reasoning')
      state.otherReceiptOutput = true;

    const now = Date.now();

    const previousProviderEventAt = state.lastProviderEventAt;

    this.streamObservabilityRecorder.observe({
      runId: state.runId,
      eventType: event.type,
      stage: "provider_event",
      transport: "provider",
      source: "worker",
      durationMs: previousProviderEventAt ? now - previousProviderEventAt : undefined,
      bytes: "delta" in event && typeof event.delta === "string"
        ? Buffer.byteLength(event.delta)
        : undefined,
    });
    state.lastProviderEventAt = now;

    if (event.type === "response.output_item.added" && event.item.type === "message") {
      const phase = event.item.phase ?? undefined;

      state.outputItems[event.item.id] = {
        phase,
        text: "",
        ...(phase === "commentary" ? { contentItemId: this.createIntermediateContentItemId(state) } : {}),
        item: event.item,
      };
    }

    if (event.type === "response.output_text.delta" && event.delta) {
      const itemId = event.item_id;
      const outputItem = itemId ? state.outputItems[itemId] : undefined;

      if (outputItem) {
        outputItem.text += event.delta;
      }

      if (outputItem?.phase === "commentary") {
        events.push({
          event: "message.intermediate.delta",
          type: "message.intermediate.delta",
          contentItemId: outputItem.contentItemId,
          delta: event.delta,
          text: outputItem.text,
          sequence_number: state.sequence_number++
        });

        return events;
      }

      this.appendFinalTextDelta(state, event.delta, events, suppressFinalTextEvents);
    }

    if (event.type === "response.reasoning_summary_text.delta" && event.delta) {
      const contentItemId = this.getReasoningContentItemId(state, event.item_id, event.summary_index);

      events.push({
        event: "message.reasoning_text.delta",
        type: "message.reasoning_text.delta",
        contentItemId,
        delta: event.delta,
        sequence_number: state.sequence_number++
      });
    }

    if (event.type === "response.reasoning_summary_text.done" && event.text) {
      events.push(...this.completeReasoningSummary(state, event));
    }

    if (event.type === "response.output_item.added" && event.item.type === "function_call") {
      events.push({
        event: "tool_call",
        type: "tool_call",
        tool_name: event.item.name,
        sequence_number: state.sequence_number++
      });
    }

    if (event.type === "response.output_item.done" && event.item.type === "function_call") {
      const toolCall = state.ordinaryVoiceReceiptTurn?.canonicalCall(event.item) ?? { ...event.item };

      state.toolCalls.push(toolCall);

      if (!deferToolInvocationPersistence) {
        const [toolInvocation] = await this.recordStartedToolInvocations({
          toolCalls: [toolCall],
          runId: state.runId,
          userId: state.userId,
          conversationId: state.conversationId,
        });

        if (toolInvocation) {
          state.ordinaryVoiceReceiptTurn?.started(toolCall, toolInvocation);
          this.upsertDisplayContentPrefix(state.displayContentPrefix, toolInvocation);

          if (toolInvocation.contentItemId) {
            state.usedContentItemIds.add(toolInvocation.contentItemId);
          }

          events.push({
            event: "message.tool_invocation.updated",
            type: "message.tool_invocation.updated",
            toolInvocation,
            sequence_number: state.sequence_number++,
          });
        }
      }
    }

    if (event.type === "response.output_item.done" && event.item.type === "reasoning") {
      state.completedMessageItems.push(event.item);
    }

    if (event.type === "response.output_item.done" && event.item.type === "message") {
      const item = event.item;
      const outputItem = state.outputItems[item.id] ?? {
        phase: item.phase,
        text: "",
        ...(item.phase === "commentary" ? { contentItemId: this.createIntermediateContentItemId(state) } : {}),
        item,
      };

      state.outputItems[item.id] = outputItem;

      const text = this.extractResponseMessageText(item) || outputItem.text;

      if (item.phase === "commentary") {
        const fallbackContent: ResponseOutputText[] = [
          {
            type: "output_text",
            text,
            annotations: [],
          }
        ];
        const completedItem: ResponseOutputMessage = {
          ...item,
          content: item.content?.length
            ? item.content
            : fallbackContent,
        };

        state.completedMessageItems.push(completedItem);

        if (text.trim()) {
          state.displayContentPrefix.push({
            type: "intermediate_text",
            contentItemId: outputItem.contentItemId,
            text,
          });

          events.push({
            event: "message.intermediate.completed",
            type: "message.intermediate.completed",
            message: {
              role: "assistant",
              content: [{ type: "intermediate_text", contentItemId: outputItem.contentItemId, text }],
            },
            sequence_number: state.sequence_number++,
          });
        }

        return events;
      }

      if (!state.reconcileCompletedText && !state.fullContent && text.trim()) {
        state.fullContent = text;
      }
    }

    return events;
  }

  private appendFinalTextDelta(
    state: StreamState,
    delta: string,
    events: LLMExecutionEvent[],
    suppressFinalTextEvents: boolean,
  ): void {
    if (!delta) return;

    state.fullContent += delta;
    if (suppressFinalTextEvents) return;

    events.push({
      event: 'message.delta',
      type: 'message.delta',
      contentItemId: state.textContentItemId,
      delta,
      sequence_number: state.sequence_number++,
    });
  }

  private extractResponseMessageText(item: { content?: Array<{ type?: string; text?: string }> }): string {
    if (!Array.isArray(item.content)) {
      return "";
    }

    return item.content
      .filter((part) => part.type === "output_text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("");
  }

  private async recordStartedToolInvocations(params: {
    toolCalls: ResponsesApiToolCall[];
    runId?: string;
    userId?: string;
    conversationId?: string | null;
  }): Promise<ToolInvocationContentItem[]> {
    if (!params.runId) {
      return [];
    }

    return measureLatency(this.loggerService, 'tool.invocation.prepare', { runId: params.runId, toolCount: params.toolCalls.length }, () =>
      Promise.all(params.toolCalls.map((toolCall) => this.toolInvocationService.recordProviderToolInvocation({
        runId: params.runId!,
        userId: params.userId,
        conversationId: params.conversationId,
        provider: 'openai_responses',
        providerToolCallId: toolCall.call_id,
        functionName: toolCall.name,
        rawArguments: this.safeParseToolArguments(toolCall.arguments),
        status: 'started',
      }))));
  }

  private async recordApprovalToolInvocationUpdates(params: {
    toolCalls: ResponsesApiToolCall[];
    approvalRequired: ApprovalRequiredEvent;
    runId?: string;
    userId?: string;
    conversationId?: string | null;
  }): Promise<ToolInvocationContentItem[]> {
    if (!params.runId || params.approvalRequired.type !== 'approval.required') {
      return [];
    }

    const toolCallsByProviderCallId = new Map(params.toolCalls.map((toolCall) => [toolCall.call_id, toolCall]));
    const updates: Promise<ToolInvocationContentItem>[] = [];

    for (const gatedToolCall of params.approvalRequired.gatedToolCalls ?? []) {
      const toolCall = toolCallsByProviderCallId.get(gatedToolCall.providerCallId);
      updates.push(this.toolInvocationService.updateProviderToolInvocation({
        runId: params.runId,
        userId: params.userId,
        conversationId: params.conversationId,
        provider: 'openai_responses',
        providerToolCallId: gatedToolCall.providerCallId,
        functionName: gatedToolCall.toolName,
        rawArguments: toolCall ? this.safeParseToolArguments(toolCall.arguments) : gatedToolCall.requestedPayloadPreview,
        status: 'requires_approval',
      }));
    }

    for (const completedToolCall of params.approvalRequired.completedToolCalls ?? []) {
      const toolCall = toolCallsByProviderCallId.get(completedToolCall.providerCallId);
      updates.push(this.toolInvocationService.updateProviderToolInvocation({
        runId: params.runId,
        userId: params.userId,
        conversationId: params.conversationId,
        provider: 'openai_responses',
        providerToolCallId: completedToolCall.providerCallId,
        functionName: completedToolCall.toolName,
        rawArguments: toolCall ? this.safeParseToolArguments(toolCall.arguments) : completedToolCall.requestedPayloadPreview,
        status: completedToolCall.executionStatus === 'failed' ? 'failed' : 'completed',
        rawResult: completedToolCall.outputPreview ?? completedToolCall.errorPreview,
      }));
    }

    return Promise.all(updates);
  }

  private async recordCheckpointTerminalToolInvocationUpdates(params: {
    runId?: string;
    userId?: string;
    conversationId?: string | null;
    checkpoint: RunApprovalCheckpoint;
  }): Promise<ToolInvocationContentItem[]> {
    if (!params.runId) {
      return [];
    }

    const terminalToolCalls = params.checkpoint.toolCalls.filter((toolCall) => (
      toolCall.executionStatus === 'succeeded' ||
      toolCall.executionStatus === 'failed' ||
      toolCall.executionStatus === 'skipped'
    ));

    return Promise.all(terminalToolCalls.map((toolCall) => this.toolInvocationService.updateProviderToolInvocation({
      runId: params.runId!,
      userId: params.userId,
      conversationId: params.conversationId,
      provider: 'openai_responses',
      providerToolCallId: toolCall.providerCallId,
      functionName: toolCall.toolName,
      rawArguments: toolCall.toolArguments,
      status: this.toToolInvocationStatus(toolCall),
      rawResult: toolCall.output ?? toolCall.error ?? null,
    })));
  }

  private toToolInvocationStatus(toolCall: RunApprovalCheckpoint['toolCalls'][number]): 'completed' | 'failed' | 'rejected' {
    if (toolCall.approvalRequired && toolCall.approvalStatus === 'rejected') {
      return 'rejected';
    }

    return toolCall.executionStatus === 'succeeded' ? 'completed' : 'failed';
  }

  private upsertDisplayContentPrefix(
    displayContentPrefix: StreamState['displayContentPrefix'],
    toolInvocation: ToolInvocationContentItem,
  ): void {
    upsertAssistantDisplayContentItems(displayContentPrefix, [toolInvocation]);
  }

  private completeReasoningSummary(
    state: StreamState,
    event: ResponseReasoningSummaryTextDoneEvent,
  ): LLMExecutionEvent[] {
    const contentItemId = this.getReasoningContentItemId(state, event.item_id, event.summary_index);
    const repeatedSummary = state.displayContentPrefix.some(item => (
      item.type === "reasoning_text"
      && item.contentItemId === contentItemId
      && item.text === event.text
    ));

    if (repeatedSummary)
      return [];

    upsertAssistantDisplayContentItems(state.displayContentPrefix, [{
      type: "reasoning_text",
      contentItemId,
      text: event.text,
    }]);

    return [{
      event: "message.reasoning_text.done",
      type: "message.reasoning_text.done",
      contentItemId,
      text: event.text,
      sequence_number: state.sequence_number++,
    }];
  }

  private getReasoningContentItemId(
    state: StreamState,
    providerItemId: string,
    summaryIndex = 0,
  ): string {
    const summaryKey = JSON.stringify([providerItemId, summaryIndex]);
    const existing = state.reasoningContentItemIds[summaryKey];

    if (existing) {
      return existing;
    }

    const contentItemId = this.createReasoningContentItemId(state);

    state.reasoningContentItemIds[summaryKey] = contentItemId;

    return contentItemId;
  }

  private createReasoningContentItemId(state: StreamState): string {
    return this.createDisplayContentItemId(state, "reasoning");
  }

  private createIntermediateContentItemId(state: StreamState): string {
    return this.createDisplayContentItemId(state, "intermediate");
  }

  private getTextContentItemId(contentItems: ContentItem[]): string {
    const existingTextItem = contentItems.find((item) => item.type === "text" && item.contentItemId);

    return existingTextItem?.type === "text" && existingTextItem.contentItemId ? existingTextItem.contentItemId : "gaia_text_1";
  }

  private createDisplayContentItemId(state: StreamState, kind: "reasoning" | "intermediate"): string {
    const key = kind === "reasoning" ? "nextReasoningContentItemIndex" : "nextIntermediateContentItemIndex";
    let contentItemId: string;

    do {
      state[key] += 1;
      contentItemId = `gaia_${kind}_${state[key]}`;
    } while (state.usedContentItemIds.has(contentItemId));

    state.usedContentItemIds.add(contentItemId);

    return contentItemId;
  }

  private collectContentItemIds(contentItems: ContentItem[]): Set<string> {
    return new Set(contentItems.flatMap((item) => (
      "contentItemId" in item && item.contentItemId ? [item.contentItemId] : []
    )));
  }

  private async handleToolCallBatch(
    params: {
      toolCalls: ResponsesApiToolCall[];
      baseMessageCount: number;
      continuationProtection?: RunApprovalProviderContinuationBinding;
    } & GetResponseStreamParams,
  ): Promise<{
    updatedInputMessages: ResponseInput;
    approvalRequired?: ApprovalRequiredEvent;
    toolCallExecutions: ToolCallExecutionRecord[]
  }> {
    const {
      toolCalls,
      messages,
      userId,
      conversationId,
      runId,
      baseMessageCount,
      abortSignal,
      toolExecutionContext: suppliedToolExecutionContext,
    } = params;
    const toolExecutionContext = suppliedToolExecutionContext ?? createToolExecutionContext({
      userId,
      conversationId,
      abortSignal,
    });

    const updatedInputMessages = [...messages];
    const toolCallExecutions: ToolCallExecutionRecord[] = [];

    if (runId) {
      const approval = await measureLatency(this.loggerService, 'tool.policy.prepare', { runId, toolCount: toolCalls.length }, () => this.runApprovalService.evaluateToolCallBatch({
        contextScope: toolExecutionContext.contextScope,
        subagentBudget: toolExecutionContext.subagentBudget,
        subagentCoordination: toolExecutionContext.subagentCoordination,
        executionSession: toolExecutionContext.executionSession,

        voiceTaskCoordination: toolExecutionContext.voiceTaskCoordination,
        runId,
        userId,
        provider: 'openai_responses',
        continuationProtection: params.continuationProtection,
        baseSnapshotRunId: runId,
        baseMessageCount,
        continuationDelta: updatedInputMessages.slice(baseMessageCount).map(item => this.toRunApprovalJsonValue(item)),
        toolCalls: toolCalls.map((toolCall) => ({
          providerCallId: toolCall.call_id,
          toolName: toolCall.name,
          toolArguments: this.safeParseToolArguments(toolCall.arguments),
        })),
      }));

      if (approval.kind === 'approval_required') {
        const approvalToolExecutionService = this.createApprovalToolExecutionService(abortSignal);
        const checkpoint = await approvalToolExecutionService.executePendingSafeToolCalls({
          checkpoint: approval.checkpoint,
          context: toolExecutionContext,
        });

        return {
          updatedInputMessages,
          approvalRequired: {
            event: 'approval.required',
            type: 'approval.required',
            approvalRequestId: approval.approvalRequest.id,
            checkpointId: approval.checkpoint.id,
            summary: approval.approvalRequest.summary,
            createdAt: approval.approvalRequest.createdAt.toISOString(),
            gatedToolCalls: approval.approvalRequest.gatedToolCalls.map((toolCall) => ({
              providerCallId: toolCall.providerCallId,
              toolName: toolCall.toolName,
              toolArgumentsHash: toolCall.toolArgumentsHash,
              summary: toolCall.summary,
              approvalCategory: toolCall.approvalCategory,
              displayArguments: toolCall.displayArguments,
              requestedPayloadPreview: toolCall.requestedPayloadPreview,
            })),
            completedToolCalls: approvalToolExecutionService.buildCompletedToolCalls(checkpoint),
          },
          toolCallExecutions,
        };
      }
    }

    const toolCallResults = await settleToolBatch(toolCalls.map(async (toolCall) => {
      try {
        this.throwIfAborted(abortSignal);

        const toolResult = await this.toolExecutor.execute({
          ...(params.ordinaryVoiceReceiptTurn && { onFreshToolResult: params.ordinaryVoiceReceiptTurn.observeExecution(toolCall) }),
          toolName: toolCall.name,
          toolArguments: toolCall.arguments,
          context: toolExecutionContext,
          providerToolCallId: toolCall.call_id,
          invocationProvider: 'openai_responses',
        });

        const output: ResponseInputItem.FunctionCallOutput = {
          type: "function_call_output",
          call_id: toolCall.call_id,
          output: formatOpenAIResponsesFunctionCallOutput(toolResult),
        };

        return {
          hadError: false,
          providerCallId: toolCall.call_id,
          functionName: toolCall.name,
          rawArguments: this.safeParseToolArguments(toolCall.arguments),
          output,
        };
      } catch (error) {
        if (error instanceof VoiceContextSuspended || error instanceof SubagentWaitSuspended || isOperationCancelledError(error, abortSignal)) {
          throw error;
        }

        this.loggerService.error("OpenAI Responses streaming tool execution failed.", {
          toolName: sanitizedToolName(toolCall.name),
          category: sanitizedToolFailureCategory(error),
        });

        const output: ResponseInputItem.FunctionCallOutput = {
          type: "function_call_output",
          call_id: toolCall.call_id,
          output: formatOpenAIResponsesFunctionCallOutput(toModelVisibleToolFailure(error)),
        };

        return {
          hadError: true,
          providerCallId: toolCall.call_id,
          functionName: toolCall.name,
          rawArguments: this.safeParseToolArguments(toolCall.arguments),
          output,
        };
      }
    }));

    const toolCallOutputs = toolCallResults.map((result) => result.output);

    toolCallExecutions.push(...toolCallResults.map((result) => ({
      providerCallId: result.providerCallId,
      functionName: result.functionName,
      rawArguments: result.rawArguments,
      status: result.hadError ? 'failed' as const : 'completed' as const,
      rawResult: this.safeParseToolArguments(result.output.output),
    })));

    updatedInputMessages.push(...toolCallOutputs);

    if (toolCallResults.some((result) => result.hadError)) {
      const correctionMessage: EasyInputMessage = {
        role: "user",
        content: TOOL_CORRECTION_INSTRUCTION,
      };

      updatedInputMessages.push(correctionMessage);
    }

    return { updatedInputMessages, toolCallExecutions };
  }

  private async resolveCheckpointedToolOutputs(
    checkpoint: RunApprovalCheckpoint,
    context: ToolExecutionContext,
    abortSignal?: AbortSignal | null,
  ): Promise<ResponseInputItem.FunctionCallOutput[]> {
    return this.createApprovalToolExecutionService(abortSignal)
      .resolveCheckpointedToolOutputs({ checkpoint, context });
  }

  private createApprovalToolExecutionService(abortSignal?: AbortSignal | null): OpenAIApprovalToolExecutionService {
    return new OpenAIApprovalToolExecutionService({
      runApprovalService: this.runApprovalService,
      toolExecutor: this.toolExecutor,
      toRunApprovalJsonValue: (value) => this.toRunApprovalJsonValue(value),
      throwIfAborted: () => this.throwIfAborted(abortSignal),
      abortSignal,
    });
  }

  private safeParseToolArguments(toolArguments: unknown): RunApprovalJsonValue {
    if (typeof toolArguments !== 'string') {
      return this.toRunApprovalJsonValue(toolArguments);
    }

    try {
      return this.toRunApprovalJsonValue(JSON.parse(toolArguments));
    } catch {
      return toolArguments;
    }
  }

  private toRunApprovalJsonValue(value: unknown): RunApprovalJsonValue {
    if (value === undefined) {
      return null;
    }

    try {
      const serialized = JSON.stringify(value);

      return serialized === undefined ? null : JSON.parse(serialized) as RunApprovalJsonValue;
    } catch {
      return String(value);
    }
  }

  private throwIfAborted(abortSignal?: AbortSignal | null): void {
    if (!abortSignal?.aborted) {
      return;
    }

    const reason =
      typeof abortSignal.reason === "string"
        ? abortSignal.reason
        : "Response streaming aborted";

    throw new OperationCancelledError(reason);
  }
}

class RequiredStreamEventBuffer {
  private readonly entries: RequiredStreamBufferEntry[] = [];

  add(event: LLMExecutionEvent): void {
    if (!isBufferedDeltaEvent(event)) {
      this.entries.push(event);

      return;
    }

    const previous = this.entries.at(-1);

    if (previous && isRequiredStreamDeltaGroup(previous) && previous.key === this.deltaKey(event)) {
      previous.fragments.push(event.delta);
      previous.latest = event;

      return;
    }

    this.entries.push({
      kind: "delta-group",
      key: this.deltaKey(event),
      first: event,
      latest: event,
      fragments: [event.delta],
    });
  }

  values(sequenceStart: number): readonly LLMExecutionEvent[] {
    return this.entries.map((entry, index) => ({
      ...(isRequiredStreamDeltaGroup(entry)
        ? {
          ...entry.first,
          ...entry.latest,
          delta: entry.fragments.join(""),
        }
        : entry),
      sequence_number: sequenceStart + index,
    }));
  }

  private deltaKey(event: BufferedDeltaEvent): string {
    return `${event.type}:${"contentItemId" in event ? event.contentItemId ?? "" : ""}`;
  }
}

type RequiredStreamBufferEntry = LLMExecutionEvent | {
  readonly kind: "delta-group";
  readonly key: string;
  readonly first: BufferedDeltaEvent;
  latest: BufferedDeltaEvent;
  readonly fragments: string[];
};

function isRequiredStreamDeltaGroup(
  entry: RequiredStreamBufferEntry,
): entry is Extract<RequiredStreamBufferEntry, { readonly kind: "delta-group" }> {
  return "kind" in entry && entry.kind === "delta-group";
}

function isBufferedDeltaEvent(event: LLMExecutionEvent): event is BufferedDeltaEvent {
  return typeof (event as MessageEvent).delta === "string"
    && (event.type === "message.delta"
      || event.type === "message.intermediate.delta"
      || event.type === "message.reasoning_text.delta");
}

class RequiredStreamCompletion {
  private completed = false;

  constructor(private readonly required: boolean | undefined) {}

  get hasCompleted(): boolean {
    return this.completed;
  }

  observe(event: OpenAI.Responses.ResponseStreamEvent): void {
    if (event.type === "response.completed") {
      this.completed = true;

      return;
    }

    if (event.type === "response.incomplete") {
      throw new LLMResponseIncompleteError(
        event.response.incomplete_details?.reason ?? event.response.status ?? "unknown",
      );
    }

    if (event.type === "response.failed") {
      throw new LLMResponseIncompleteError(
        event.response.error?.code ?? event.response.status ?? "response_failed",
      );
    }

    if (event.type === "error") {
      throw new LLMResponseIncompleteError("provider_stream_error");
    }
  }

  assertCompleted(): void {
    if (this.required && !this.completed) {
      throw new LLMResponseIncompleteError("stream_terminated_without_completion");
    }
  }
}

/** Keep transport diagnostics useful without logging endpoint, socket or response contents. */
function streamFailureIdentity(error: unknown): { errorName: string; transportCode?: string } {
  const knownNames = new Set(["Error", "TypeError", "APIConnectionError", "APIConnectionTimeoutError"]);
  const transportCodes = new Set([
    "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
    "UND_ERR_ABORTED", "UND_ERR_CLOSED", "UND_ERR_DESTROYED",
    "UND_ERR_REQ_CONTENT_LENGTH_MISMATCH", "UND_ERR_RES_CONTENT_LENGTH_MISMATCH",
    "ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT",
  ]);
  const value = error instanceof Error ? error : undefined;
  const cause = value?.cause && typeof value.cause === "object"
    ? value.cause as { code?: unknown } : undefined;
  const code = cause?.code;

  return {
    errorName: value && knownNames.has(value.name) ? value.name : "ProviderError",
    ...(typeof code === "string" && transportCodes.has(code)
      ? { transportCode: code } : {}),
  };
}
