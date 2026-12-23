import { getToolRoundBudget } from '../../../domain/services/runs/ToolRoundBudget.js';
import { openContextManagedStream } from '../../ai/llm/execution/ContextOverflowRecovery.js';
import type { RunContextAdapter } from '../../../domain/ports/ai/llm/RunContextAdapter.js';
import { AIExecutionFailure, classifyAIExecutionFailure } from '../../../domain/errors/AIExecutionFailure.js';
import { isRunControlSignal } from '../../ai/llm/execution/RunControlSignal.js';
import { providerFailure } from '../telemetry/providerFailure.js';
import { inject, injectable, optional } from "inversify";
import { LLMExecutionEvent } from "../../../domain/models/messages/MessageEvent.js";
import { getNextGaiaReasoningIndex, withGaiaTextContentItemIds } from "../../../domain/models/messages/ContentItemGuards.js";
import type { ContentItem } from "../../../domain/models/messages/Message.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import {
  isOperationCancelledError,
  OperationCancelledError,
} from "../../../domain/errors/OperationCancelledError.js";
import CoreTypes from "../../di/types.js";
import { DefaultToolExecutor } from "../../ai/tools/executors/DefaultToolExecutor.js";
import type { ToolExecutionContext } from "../../../domain/models/tools/ToolExecutionContext.js";
import { createToolExecutionContext } from "../../../domain/services/tools/ToolExecutionContextPolicy.js";
import { LLMResponseIncompleteError } from "../../../domain/errors/LLMResponseIncompleteError.js";
import { ToolReference } from "../../../domain/models/tools/ToolReference.js";
import {
  ChatCompletionMessageCodec,
  ChatCompletionStreamDecoder,
  ChatCompletionToolCallDelta,
  DecodedChatCompletionStreamChunk,
} from "../../models/chat/completions/ChatCompletionMessageCodec.js";
import { ChatCompletionStreamRequest } from "../../models/chat/completions/ChatCompletionRequest.js";
import type { RunApprovalCheckpoint } from "../../../domain/models/runs/RunApproval.js";
import {
  ChatCompletionCanonicalToolTurn,
  ChatCompletionService,
  restoreChatCompletionContext,
  ChatCompletionToolTurnResult,
} from "./ChatCompletionService.js";
import { ToolProcessor } from "../../ai/tools/processing/ToolProcessor.js";

interface StreamState {
  fullContent: string;
  textContentItemId: string;
  toolCalls: Array<{
    id: string;
    name: string;
    arguments: string;
    type: string;
    index: number;
  }>;
  currentReasoningBlock: string;
  reasoningContentItemId: string;
  sequence_number: number;
}

interface ReasoningContentBlock {
  contentItemId: string;
  text: string;
}

interface ChatCompletionStreamOptions<TProviderMessage> {
  contextAdapter?: RunContextAdapter<TProviderMessage>;
  maximumToolCallTurns?: number | null;
  requireCompleteOutput?: boolean;
  runId?: string;
  approvalResumeCheckpoint?: RunApprovalCheckpoint | null;
  assistantContentPrefix?: readonly ContentItem[];
}

@injectable()
export class ChatCompletionStreamService {
  constructor(
    @inject(CoreTypes.ToolExecutor) private readonly toolExecutor: DefaultToolExecutor,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ToolProcessor) private readonly toolProcessor: ToolProcessor,
    @inject(CoreTypes.ChatCompletionService) @optional() private chatCompletionService?: ChatCompletionService,
  ) {}

  async *getResponseStream<TProviderMessage, TProviderChunk>(
    createChatCompletionStream: ChatCompletionStreamRequest<TProviderMessage, TProviderChunk>,
    initialChatCompletionStream: AsyncIterable<TProviderChunk> | null,
    inputMessages: readonly TProviderMessage[],
    model: string,
    tools: readonly ToolReference[] | null | undefined,
    codec: ChatCompletionMessageCodec<TProviderMessage>,
    decoder: ChatCompletionStreamDecoder<TProviderChunk>,
    userId: string,
    conversationId: string | undefined | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: ToolExecutionContext,
    options: ChatCompletionStreamOptions<TProviderMessage> = {},
  ): AsyncGenerator<LLMExecutionEvent> {
    const context = toolExecutionContext ?? createToolExecutionContext({
      userId,
      conversationId,
      abortSignal,
    });
    let sequence_number = 0;
    let messages = [...inputMessages];
    const maximumToolCallTurns = options.maximumToolCallTurns === undefined ? 10 : options.maximumToolCallTurns;
    const continuationTurns: ChatCompletionCanonicalToolTurn[] = [];
    const allReasoningSummaries: ReasoningContentBlock[] = [];
    const firstReasoningIndex = getNextGaiaReasoningIndex(options.assistantContentPrefix ?? []);

    try {
      let providerStream = initialChatCompletionStream;

      if (options.approvalResumeCheckpoint) {
        const resumed = await this.getChatCompletionService().resumeToolCompletionResponse(
          options.approvalResumeCheckpoint, model, codec, context, tools, abortSignal,
        );

        if (resumed.kind === 'approval_required') {
          yield { ...resumed.event, sequence_number: sequence_number++ };

          return;
        }

        messages = restoreChatCompletionContext(messages, resumed.messages, options.approvalResumeCheckpoint, context);
        continuationTurns.push(...resumed.continuationTurns);
        tools = resumed.remainingTools ?? tools;
        providerStream = null;
      }

      const budget = getToolRoundBudget(maximumToolCallTurns, context, continuationTurns.length);

      messages = await this.prepareContext(context, model, messages, options.contextAdapter);

      if (!providerStream && (context.executionSession || options.approvalResumeCheckpoint)) {
        providerStream = await openContextManagedStream(context,
          () => createChatCompletionStream(messages, model, tools, undefined, abortSignal),
          reduced => { messages = [...reduced] as TProviderMessage[]; });
      }

      if (!providerStream) {
        throw new LLMResponseIncompleteError('Chat completion stream was not initialized');
      }

      while (true) {
        const state: StreamState = {
          fullContent: '',
          textContentItemId: 'gaia_text_1',
          toolCalls: [],
          currentReasoningBlock: '',
          reasoningContentItemId: `gaia_reasoning_${firstReasoningIndex + allReasoningSummaries.length}`,
          sequence_number,
        };

        try {
          const outcome = yield* this.decodeProviderStream(
            providerStream, decoder, state, allReasoningSummaries, abortSignal, options.requireCompleteOutput, context,
          );

          if (outcome !== 'tools') return;

          budget.consume();
          const toolTurn = await this.handleToolCalls(
            state, allReasoningSummaries, model, tools, codec, context, abortSignal,
            options.runId, inputMessages.length, continuationTurns,
          );

          if (toolTurn.kind === 'approval_required') {
            yield { ...toolTurn.event, sequence_number: state.sequence_number++ };

            return;
          }

          messages.push(...toolTurn.messages);
          continuationTurns.push(...toolTurn.continuationTurns);
          messages = await this.prepareContext(context, model, messages, options.contextAdapter);
          providerStream = await openContextManagedStream(context,
            () => createChatCompletionStream(messages, model, tools, undefined, abortSignal),
            reduced => { messages = [...reduced] as TProviderMessage[]; });
        } finally {
          sequence_number = state.sequence_number;
        }
      }
    } catch (error: unknown) {
      yield* this.handleStreamError(error, sequence_number, abortSignal, context);
    }
  }

  private prepareContext<T>(context: ToolExecutionContext, model: string, messages: T[], adapter?: RunContextAdapter<T>) {
    return context.executionSession
      ? context.executionSession.prepareRequest({ provider: 'chat_completions', model, codecVersion: 1 }, messages, adapter)
      : Promise.resolve(messages);
  }

  private async *decodeProviderStream<T>(
    stream: AsyncIterable<T>, decoder: ChatCompletionStreamDecoder<T>, state: StreamState,
    reasoning: ReasoningContentBlock[], signal?: AbortSignal | null, requireCompleteOutput?: boolean,
    context?: ToolExecutionContext,
  ): AsyncGenerator<LLMExecutionEvent, 'tools' | 'finished'> {
    let outcome: 'tools' | 'finished' = 'finished';
    let terminalReason: DecodedChatCompletionStreamChunk['finishReason'];
    let usage: DecodedChatCompletionStreamChunk['usage'];

    for await (const chunk of stream) {
      this.throwIfAborted(signal);
      const decoded = decoder.decode(chunk);

      usage = decoded.usage ?? usage;
      yield* this.handleDecodedDeltas(state, decoded);

      switch (decoded.finishReason) {
        case 'tool_calls':
        case 'function_call':
          outcome = 'tools';
          terminalReason = decoded.finishReason;
          break;
        case 'stop':
        case 'length':
        case 'content_filter':
          terminalReason = decoded.finishReason;
          break;
      }
    }

    // Usage can arrive in a trailing chunk after finish_reason, including an
    // empty choices array. Drain the stream before settling or starting tools.
    await context?.onModelUsage?.(usage ?? {});

    if (terminalReason) {
      if (outcome === 'tools') return outcome;

      this.validateCompletedResponse(state, terminalReason, requireCompleteOutput);
      yield* this.handleFinishStop(state, reasoning);

      return 'finished';
    }

    if (requireCompleteOutput) {
      this.throwIfAborted(signal);

      throw new LLMResponseIncompleteError('Chat completion stream ended without a terminal event');
    }

    return 'finished';
  }

  private *handleDecodedDeltas(
    state: StreamState, decoded: DecodedChatCompletionStreamChunk,
  ): Generator<LLMExecutionEvent> {
    if (decoded.textDelta) yield* this.handleContentDelta(state, decoded.textDelta);
    if (decoded.toolCallDeltas) yield* this.handleToolCallDelta(state, decoded.toolCallDeltas);
    if (decoded.reasoningDelta) yield* this.handleReasoningDelta(state, decoded.reasoningDelta);
  }

  private validateCompletedResponse(state: StreamState, reason: string, required?: boolean): void {
    if (!required) return;

    if (reason !== 'stop') {
      throw new LLMResponseIncompleteError(reason === 'length' ? 'max_output_tokens' : 'chat_completion_incomplete');
    }

    if (!state.fullContent) {
      throw new LLMResponseIncompleteError('Chat completion stream returned an empty required response');
    }
  }

  private *handleStreamError(error: unknown, sequence_number: number, signal?: AbortSignal | null, context?: ToolExecutionContext): Generator<LLMExecutionEvent> {
    if (isRunControlSignal(error) || error instanceof LLMResponseIncompleteError) throw error;

    if (error instanceof AIExecutionFailure) {
      yield {
        event: 'error', type: 'error', error: error.message, code: error.code,
        category: error.category, retryable: error.retryable, sequence_number,
      };
      return;
    }

    if (isOperationCancelledError(error, signal)) {
      if (context?.subagentBudget || context?.subagentCoordination) throw error;
      this.loggerService.info('Chat-completion streaming was cancelled.');
      return;
    }

    const failure = providerFailure(error);
    const httpStatus = failure.httpStatus;
    const reason = toolGenerationFailed(error) ? 'tool_generation_failed' : failure.reason;
    this.loggerService.error('Chat-completion streaming failed.', {
      category: sanitizedErrorType(error),
      ...(reason !== 'unknown' && { reason }),
      ...(httpStatus && { httpStatus }),
    });
    if (httpStatus) {
      // Classify the HTTP result without retaining an SDK error body or replaying a tool batch.
      const failure = classifyAIExecutionFailure({ status: httpStatus });
      yield {
        event: 'error', type: 'error', error: failure.message, code: failure.code,
        category: failure.category, retryable: failure.retryable, sequence_number,
      };
      return;
    }
    yield { event: 'error', type: 'error', error: 'Chat completion streaming failed', sequence_number };
  }


  private *handleContentDelta(state: StreamState, delta: string): Generator<LLMExecutionEvent> {
    state.fullContent += delta;
    yield {
      event: "message.delta",
      type: "message.delta",
      contentItemId: state.textContentItemId,
      delta,
      sequence_number: state.sequence_number++
    };
  }

  private *handleToolCallDelta(
    state: StreamState,
    toolCallDeltas: readonly ChatCompletionToolCallDelta[],
  ): Generator<LLMExecutionEvent> {
    for (const toolCall of toolCallDeltas) {
      let call = state.toolCalls[toolCall.index] || {
        id: toolCall.id ?? "",
        name: toolCall.function?.name ?? "",
        arguments: "",
        type: toolCall.type ?? "function",
        index: toolCall.index
      };

      if (toolCall.id)
        call.id = toolCall.id;
      if (toolCall.type)
        call.type = toolCall.type;
      if (toolCall.function?.name)
        call.name = toolCall.function.name;

      if (toolCall.function?.arguments) {
        call.arguments += toolCall.function.arguments;
      }

      state.toolCalls[toolCall.index] = call;

      yield {
        event: "tool_call",
        type: "tool_call",
        tool_name: call.name,
        sequence_number: state.sequence_number++
      };
    }
  }

  private *handleReasoningDelta(
    state: StreamState,
    reasoning: string,
  ): Generator<LLMExecutionEvent> {
    state.currentReasoningBlock += reasoning;
    yield {
      type: 'message.reasoning_text.delta',
      event: 'message.reasoning_text.delta',
      contentItemId: state.reasoningContentItemId,
      delta: reasoning,
      sequence_number: state.sequence_number++
    };
  }

  private *handleFinishStop(
    state: StreamState,
    allReasoningSummaries: ReasoningContentBlock[],
  ): Generator<LLMExecutionEvent> {
    if (state.fullContent) {
      this.completeReasoningBlock(state, allReasoningSummaries);

      const contentParts: Array<
        | { type: "reasoning_text"; contentItemId: string; text: string }
        | { type: "text"; contentItemId: string; text: string }
      > = [];

      for (const reasoningBlock of allReasoningSummaries) {
        contentParts.push({
          type: "reasoning_text",
          contentItemId: reasoningBlock.contentItemId,
          text: reasoningBlock.text,
        });
      }

      contentParts.push({ type: "text", contentItemId: state.textContentItemId, text: state.fullContent });

      yield {
        event: "message.completed",
        type: "message.completed",
        message: withGaiaTextContentItemIds({
          content: contentParts,
          role: "assistant"
        }),
        sequence_number: state.sequence_number++
      };
    }
  }

  private async handleToolCalls<TProviderMessage>(
    state: StreamState,
    allReasoningSummaries: ReasoningContentBlock[],
    model: string,
    tools: readonly ToolReference[] | null | undefined,
    codec: ChatCompletionMessageCodec<TProviderMessage>,
    context: ToolExecutionContext,
    abortSignal?: AbortSignal | null,
    runId?: string,
    baseMessageCount = 0,
    priorToolTurns: readonly ChatCompletionCanonicalToolTurn[] = [],
  ): Promise<ChatCompletionToolTurnResult<TProviderMessage>> {
    const turnReasoning = codec.preserveToolCallReasoning ? state.currentReasoningBlock : undefined;
    this.completeReasoningBlock(state, allReasoningSummaries);

    for (const call of state.toolCalls) {
      if (!call.id || !call.name || call.type !== "function") {
        throw new LLMResponseIncompleteError("Chat completion returned an incomplete tool call");
      }
    }

    const result = await this.getChatCompletionService().handleApprovalAwareToolCompletionResponse(
      {
        object: "chat.completion",
        choices: [
          {
            index: 0,
            finish_reason: "tool_calls",
            logprobs: null,
            message: {
              role: "assistant",
              content: state.fullContent || null,
              ...(turnReasoning ? { reasoning: turnReasoning } : {}),
              tool_calls: state.toolCalls.map(call => ({
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: call.arguments },
              })),
            },
          }
        ],
      },
      model,
      codec,
      context.userId,
      context.conversation?.id,
      abortSignal,
      context,
      runId,
      tools,
      baseMessageCount,
      priorToolTurns,
    );

    state.fullContent = "";
    state.toolCalls = [];

    return result;
  }

  private completeReasoningBlock(
    state: StreamState,
    allReasoningSummaries: ReasoningContentBlock[],
  ): void {
    if (!state.currentReasoningBlock) {
      return;
    }

    allReasoningSummaries.push({
      contentItemId: state.reasoningContentItemId,
      text: state.currentReasoningBlock,
    });
    state.currentReasoningBlock = "";
  }

  private getChatCompletionService(): ChatCompletionService {
    this.chatCompletionService ??= new ChatCompletionService(
      this.loggerService,
      this.toolExecutor,
      this.toolProcessor,
    );

    return this.chatCompletionService;
  }

  private throwIfAborted(abortSignal?: AbortSignal | null): void {
    if (!abortSignal?.aborted) {
      return;
    }

    const reason =
      typeof abortSignal.reason === "string"
        ? abortSignal.reason
        : "Streaming aborted";

    throw new OperationCancelledError(reason);
  }
}

// Some SDKs deliver a failed tool generation inside a successful HTTP stream.
function toolGenerationFailed(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ('code' in error && error.code === 'tool_use_failed') return true;
  const detail = 'error' in error ? error.error : undefined;
  return typeof detail === 'object' && detail !== null && 'code' in detail && detail.code === 'tool_use_failed';
}

function sanitizedErrorType(error: unknown): string {
  if (!(error instanceof Error))
    return "unknown_error";

  return /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(error.name)
    ? error.name
    : "Error";
}
