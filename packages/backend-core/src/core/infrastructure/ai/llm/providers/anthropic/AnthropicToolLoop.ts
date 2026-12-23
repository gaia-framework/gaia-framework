import { getToolRoundBudget } from '../../../../../domain/services/runs/ToolRoundBudget.js';
import { openContextManagedStream, withContextOverflowRecovery } from '../../execution/ContextOverflowRecovery.js';
import { anthropicUsage } from '../../../../services/chat/ProviderRequestUsage.js';
import type Anthropic from "@anthropic-ai/sdk";
import { settleToolBatch } from '../../../tools/executors/SettleToolBatch.js';
import { LLMResponseIncompleteError } from "../../../../../domain/errors/LLMResponseIncompleteError.js";
import { isOperationCancelledError } from "../../../../../domain/errors/OperationCancelledError.js";
import { isRunControlSignal } from '../../execution/RunControlSignal.js';
import type { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import type { ToolExecutionContext } from "../../../../../domain/models/tools/ToolExecutionContext.js";
import type { DefaultToolExecutor } from "../../../tools/executors/DefaultToolExecutor.js";
import {
  sanitizedToolFailureCategory,
  sanitizedToolName,
  TOOL_CORRECTION_INSTRUCTION,
  toModelVisibleToolFailure,
} from "../../../tools/executors/ToolExecutionFailure.js";
import { createAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import { ensureAnthropicTerminalResponse } from "./AnthropicResponsePolicy.js";
import { getFinalSchemaText } from "./AnthropicStructuredOutputPolicy.js";
import type { ToolInvocationService } from "../../../../../domain/services/tools/ToolInvocationService.js";
import type { RunApprovalCheckpoint, RunApprovalJsonValue } from "../../../../../domain/models/runs/RunApproval.js";
import type { ApprovalRequiredEvent } from "../../../../../domain/models/messages/MessageEvent.js";
import type { ContentItem, Message, MessageContentInput, ToolInvocationContentItem } from "../../../../../domain/models/messages/Message.js";
import type { LLMFinalCandidateDecision } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import { AssistantResponseEventBuilder } from "../../../../../domain/models/messages/AssistantResponseEventBuilder.js";
import {
  AnthropicMessageStream,
  type AnthropicStreamTurnUpdate,
  projectAnthropicMessageStream,
} from "./AnthropicMessageStream.js";
import type { AnthropicApprovalCoordinator } from "./AnthropicApprovalCoordinator.js";
import { appendRejectedFinalCandidateCorrection, retireRejectedFinalCandidatePair, type RejectedFinalCandidatePair } from '../../context/RejectedFinalCandidateHistory.js';

interface AnthropicToolExecutionOptions {
  readonly messages: readonly Anthropic.Messages.MessageParam[];
  readonly prepareContext?: (messages: readonly Anthropic.Messages.MessageParam[]) => Promise<Anthropic.Messages.MessageParam[]>;
  readonly maxIterations: number | null;
  readonly toolExecutionContext: ToolExecutionContext;
  readonly toolExecutor: DefaultToolExecutor;
  readonly toolInvocationService?: ToolInvocationService;
  readonly provider: "anthropic" | "azure_anthropic";
  readonly loggerService: LoggerService;
  readonly approvalCoordinator?: AnthropicApprovalCoordinator;
  readonly approvalResumeCheckpoint?: RunApprovalCheckpoint | null;
  readonly baseMessageCount?: number;
  readonly requireFinalTextBlock?: boolean;
  readonly beforeFinalCandidate?: (candidate: Anthropic.Messages.MessageParam, remainingToolTurns: number) => Promise<LLMFinalCandidateDecision>;
}

export interface AnthropicToolLoopOptions extends AnthropicToolExecutionOptions {
  readonly messages: readonly Anthropic.Messages.MessageParam[];
  readonly request: (
    messages: readonly Anthropic.Messages.MessageParam[],
  ) => Promise<Anthropic.Messages.Message>;
}

export type AnthropicToolLoopUpdate =
  | { readonly kind: "reasoning_text"; readonly text: string }
  | { readonly kind: "tool_invocation"; readonly toolInvocation: ToolInvocationContentItem }
  | { readonly kind: "approval_required"; readonly event: ApprovalRequiredEvent }
  | { readonly kind: "completed"; readonly message: Anthropic.Messages.MessageParam; readonly finalMessage?: Message<MessageContentInput> };

export interface AnthropicStreamingToolLoopOptions extends AnthropicToolExecutionOptions {
  readonly messages: readonly Anthropic.Messages.MessageParam[];
  readonly request: (
    messages: readonly Anthropic.Messages.MessageParam[],
  ) => AnthropicMessageStream;
  readonly textContentItemId: string;
}

export type AnthropicStreamingToolLoopUpdate =
  | { readonly kind: "text_delta"; readonly contentItemId: string; readonly delta: string }
  | { readonly kind: "reasoning_delta"; readonly contentItemId: string; readonly delta: string }
  | { readonly kind: "reasoning_done"; readonly contentItemId: string; readonly text: string }
  | { readonly kind: "tool_call"; readonly toolName: string }
  | { readonly kind: "tool_invocation"; readonly toolInvocation: ToolInvocationContentItem }
  | { readonly kind: "approval_required"; readonly event: ApprovalRequiredEvent }
  | { readonly kind: "completed"; readonly message: Anthropic.Messages.MessageParam; readonly finalMessage?: Message<MessageContentInput> };

type AnthropicCommonToolLoopUpdate = Extract<
  AnthropicToolLoopUpdate,
  { kind: "tool_invocation" | "approval_required" }
>;

export interface AnthropicToolLoopResult {
  readonly message: Anthropic.Messages.MessageParam;
  readonly displayContent: readonly ContentItem[];
  readonly finalMessage?: Message<MessageContentInput>;
}

export async function runAnthropicToolLoop(
  options: AnthropicToolLoopOptions,
): Promise<AnthropicToolLoopResult> {
  const builder = new AssistantResponseEventBuilder();
  let completedMessage: Anthropic.Messages.MessageParam | undefined;
  let finalMessage: Message<MessageContentInput> | undefined;

  for await (const update of streamAnthropicToolLoop(options)) {
    if (update.kind === "reasoning_text") {
      builder.appendReasoningText(update.text);
    } else if (update.kind === "tool_invocation") {
      builder.upsertToolInvocation(update.toolInvocation);
    } else if (update.kind === "completed") {
      completedMessage = update.message;
      finalMessage = update.finalMessage;
    } else {
      throw new LLMResponseIncompleteError("anthropic_tool_loop_paused_for_approval");
    }
  }

  if (!completedMessage) {
    throw new LLMResponseIncompleteError("anthropic_tool_loop_missing_terminal_message");
  }

  return {
    message: completedMessage,
    displayContent: builder.getContentPrefix(),
    ...(finalMessage ? { finalMessage } : {}),
  };
}

function initialAnthropicMessages(options: Pick<AnthropicToolLoopOptions, 'approvalResumeCheckpoint' | 'toolExecutionContext' | 'messages'>): Anthropic.Messages.MessageParam[] {
  return options.approvalResumeCheckpoint?.baseMessageCount === 0 && options.toolExecutionContext.executionSession
    ? [] : [...options.messages];
}

export async function* streamAnthropicToolLoop(
  options: AnthropicToolLoopOptions,
): AsyncGenerator<AnthropicToolLoopUpdate> {
  let contextMessages = initialAnthropicMessages(options);

  contextMessages.push(...(yield* resumeApproval(options)));

  const budget = getToolRoundBudget(options.maxIterations, options.toolExecutionContext);
  let rejectedPair: RejectedFinalCandidatePair<Anthropic.Messages.MessageParam> | undefined;
  let requestCount = 0;

  while (true) {
    if (requestCount++ > 0) await options.toolExecutionContext.beforeModelContinuation?.();

    contextMessages = await options.prepareContext?.(contextMessages) ?? contextMessages;

    const response = await withContextOverflowRecovery(options.toolExecutionContext, () => options.request(contextMessages),
      reduced => { contextMessages = [...reduced] as Anthropic.Messages.MessageParam[]; });

    await options.toolExecutionContext.onModelUsage?.(anthropicUsage(response.usage));

    rejectAnthropicRefusal(response);

    const assistantMessage = toAssistantMessage(response.content);
    const candidate = options.requireFinalTextBlock ? toVisibleAssistantMessage([getFinalSchemaText(response)]) : assistantMessage;

    for (const text of getVisibleAnthropicReasoning(response.content)) {
      yield { kind: "reasoning_text", text };
    }

    contextMessages.push(assistantMessage);

    const toolUses = getToolUses(response);

    if (toolUses.length === 0) {
      ensureAnthropicTerminalResponse(response.stop_reason);

      const decision = await reviewFinalCandidate(options, candidate, budget.remaining);

      if (decision?.kind === 'continue') {
        budget.consume();

        const revision = appendAnthropicRevision(contextMessages, assistantMessage, decision.instruction, rejectedPair);

        contextMessages = revision.history;
        rejectedPair = revision.pair;
        continue;
      }

      yield { kind: "completed", message: candidate, ...(decision ? { finalMessage: decision.message } : {}) };

      return;
    }

    budget.consume();
    contextMessages = retireRejectedFinalCandidatePair(contextMessages, rejectedPair);
    rejectedPair = undefined;

    const resultMessage = yield* processToolTurn(options, response, assistantMessage, toolUses, contextMessages);

    if (!resultMessage)
      return;

    contextMessages.push(resultMessage);
  }

}

export async function* streamAnthropicNativeToolLoop(
  options: AnthropicStreamingToolLoopOptions,
): AsyncGenerator<AnthropicStreamingToolLoopUpdate> {
  let contextMessages = initialAnthropicMessages(options);
  const visibleTextParts: string[] = [];

  contextMessages.push(...(yield* resumeApproval(options)));

  const budget = getToolRoundBudget(options.maxIterations, options.toolExecutionContext);
  let rejectedPair: RejectedFinalCandidatePair<Anthropic.Messages.MessageParam> | undefined;
  let requestCount = 0;

  while (true) {
    if (requestCount++ > 0) await options.toolExecutionContext.beforeModelContinuation?.();

    contextMessages = await options.prepareContext?.(contextMessages) ?? contextMessages;
    let nativeStream: AnthropicMessageStream | undefined;
    const events = await openContextManagedStream(options.toolExecutionContext, () => {
      nativeStream = options.request(contextMessages);
      return Promise.resolve(nativeStream);
    }, reduced => { contextMessages = [...reduced] as Anthropic.Messages.MessageParam[]; });
    const stream: AnthropicMessageStream = {
      get currentMessage() {
        return nativeStream?.currentMessage;
      },
      abort: () => nativeStream?.abort(),
      finalMessage: () => nativeStream!.finalMessage(),
      [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](),
    };
    const holdText = Boolean(options.beforeFinalCandidate || options.requireFinalTextBlock);
    const response = yield* projectAnthropicStreamTurn(stream, options.textContentItemId, visibleTextParts.length > 0, holdText);

    await options.toolExecutionContext.onModelUsage?.(anthropicUsage(response.usage));

    rejectAnthropicRefusal(response);

    const turnText = options.requireFinalTextBlock ? getFinalSchemaText(response) : getVisibleAnthropicText(response.content).join("");

    if (turnText) visibleTextParts.push(turnText);

    const assistantMessage = toAssistantMessage(response.content);

    contextMessages.push(assistantMessage);

    const toolUses = getToolUses(response);

    if (toolUses.length === 0) {
      ensureAnthropicTerminalResponse(response.stop_reason);

      const decision = await reviewFinalCandidate(options, toVisibleAssistantMessage(visibleTextParts), budget.remaining);

      if (decision?.kind === 'continue') {
        budget.consume();
        discardCandidateText(visibleTextParts, turnText);

        const revision = appendAnthropicRevision(contextMessages, assistantMessage, decision.instruction, rejectedPair);

        contextMessages = revision.history;
        rejectedPair = revision.pair;
        continue;
      }

      yield {
        kind: "completed",
        message: toVisibleAssistantMessage(visibleTextParts),
        ...(decision ? { finalMessage: decision.message } : {}),
      };

      return;
    }

    budget.consume();
    contextMessages = retireRejectedFinalCandidatePair(contextMessages, rejectedPair);
    rejectedPair = undefined;

    const resultMessage = yield* processToolTurn(options, response, assistantMessage, toolUses, contextMessages);

    if (!resultMessage)
      return;

    contextMessages.push(resultMessage);
  }

}

function appendAnthropicRevision(history: readonly Anthropic.Messages.MessageParam[], candidate: Anthropic.Messages.MessageParam,
  instruction: string, previous: RejectedFinalCandidatePair<Anthropic.Messages.MessageParam> | undefined) {
  const eligible = typeof candidate.content === 'string'
    || candidate.content.every(block => ['text', 'thinking', 'redacted_thinking'].includes(block.type));
  const feedback: Anthropic.Messages.MessageParam = { role: 'user', content: [{ type: 'text', text: instruction }] };

  return appendRejectedFinalCandidateCorrection(history, feedback, previous, eligible);
}

function discardCandidateText(parts: string[], turnText: string): void {
  if (turnText) parts.pop();
}

async function reviewFinalCandidate(options: AnthropicToolExecutionOptions, candidate: Anthropic.Messages.MessageParam, remaining: number): Promise<LLMFinalCandidateDecision | undefined> {
  options.toolExecutionContext.abortSignal?.throwIfAborted();

  const decision = await options.beforeFinalCandidate?.(candidate, remaining);

  options.toolExecutionContext.abortSignal?.throwIfAborted();

  if (decision?.kind === 'continue' && (remaining < 1 || !decision.instruction.trim() || decision.instruction.length > 16000)) {
    throw new LLMResponseIncompleteError('tool_call_limit_exceeded');
  }

  return decision;
}

async function* projectAnthropicStreamTurn(
  stream: AnthropicMessageStream,
  textContentItemId: string,
  hasPreviousText: boolean,
  holdText = false,
): AsyncGenerator<Exclude<AnthropicStreamTurnUpdate, { kind: "completed" }>, Anthropic.Messages.Message> {
  let response: Anthropic.Messages.Message | undefined;
  let turnSeparator = hasPreviousText ? "\n\n" : "";

  for await (const update of projectAnthropicMessageStream(stream, textContentItemId)) {
    if (update.kind === "completed") {
      response = update.message;
      continue;
    }

    if (holdText && update.kind === 'text_delta') continue;

    // Provider turns are independent text segments; individual deltas within
    // one turn must still concatenate verbatim, including split Markdown.
    if (update.kind === "text_delta" && turnSeparator) {
      yield { ...update, delta: turnSeparator };
      turnSeparator = "";
    }

    yield update;
  }

  if (!response) {
    throw new LLMResponseIncompleteError("anthropic_stream_missing_terminal_message");
  }

  return response;
}

function toVisibleAssistantMessage(textParts: readonly string[]): Anthropic.Messages.MessageParam {
  return {
    role: "assistant",
    content: textParts.length > 0 ? [{ type: "text", text: textParts.join("\n\n") }] : [],
  };
}

async function* resumeApproval(
  options: AnthropicToolExecutionOptions,
): AsyncGenerator<AnthropicCommonToolLoopUpdate, readonly Anthropic.Messages.MessageParam[]> {
  if (!options.approvalResumeCheckpoint)
    return [];

  if (!options.approvalCoordinator) {
    throw new Error("Anthropic approval coordinator is unavailable.");
  }

  const resolution = await options.approvalCoordinator.resume(
    options.approvalResumeCheckpoint,
    options.toolExecutionContext,
  );

  for (const toolInvocation of resolution.toolInvocations) {
    yield { kind: "tool_invocation", toolInvocation };
  }

  return resolution.messages;
}

async function* processToolTurn(
  options: AnthropicToolExecutionOptions,
  response: Anthropic.Messages.Message,
  assistantMessage: Anthropic.Messages.MessageParam,
  toolUses: readonly Anthropic.Messages.ToolUseBlock[],
  contextMessages: readonly Anthropic.Messages.MessageParam[],
): AsyncGenerator<AnthropicCommonToolLoopUpdate, Anthropic.Messages.MessageParam | null> {
  yield* recordToolInvocations(options, response.id, toolUses, "started");

  const approval = await evaluateApproval(options, response, assistantMessage, toolUses, contextMessages);

  if (approval) {
    for (const toolInvocation of approval.toolInvocations) {
      yield { kind: "tool_invocation", toolInvocation };
    }

    yield { kind: "approval_required", event: approval.event };

    return null;
  }

  const outcomes = await settleToolBatch(toolUses.map(toolUse => executeToolUse(toolUse, options)));

  yield* recordToolInvocations(options, response.id, toolUses, "terminal", outcomes);

  return buildToolResultMessage(outcomes);
}

async function* recordToolInvocations(
  options: AnthropicToolExecutionOptions,
  providerResponseId: string,
  toolUses: readonly Anthropic.Messages.ToolUseBlock[],
  phase: "started" | "terminal",
  outcomes?: readonly ToolUseOutcome[],
): AsyncGenerator<Extract<AnthropicCommonToolLoopUpdate, { kind: "tool_invocation" }>> {
  const invocations = await Promise.all(toolUses.map((toolUse, index) => {
    const terminalOutcome = phase === "terminal" ? outcomes?.[index] : undefined;

    if (phase === "terminal" && !terminalOutcome) {
      throw new LLMResponseIncompleteError("anthropic_tool_outcome_missing");
    }

    return recordInvocation(
      options,
      toolUse,
      providerResponseId,
      terminalOutcome?.status ?? "started",
      terminalOutcome?.result,
    );
  }));

  for (const toolInvocation of invocations) {
    if (toolInvocation)
      yield { kind: "tool_invocation", toolInvocation };
  }

}

function buildToolResultMessage(
  outcomes: readonly ToolUseOutcome[],
): Anthropic.Messages.MessageParam {
  const content: Anthropic.Messages.ContentBlockParam[] = outcomes.map(outcome => outcome.resultBlock);

  if (outcomes.some(outcome => outcome.status === "failed")) {
    content.push({ type: "text", text: TOOL_CORRECTION_INSTRUCTION });
  }

  return { role: "user", content };
}

function rejectAnthropicRefusal(response: Anthropic.Messages.Message): void {
  if (response.stop_reason === "refusal") {
    throw createAIExecutionFailure("provider_request_rejected", response);
  }

}

function getToolUses(
  response: Anthropic.Messages.Message,
): Anthropic.Messages.ToolUseBlock[] {
  const toolUses = response.content.filter(
    (block): block is Anthropic.Messages.ToolUseBlock => block.type === "tool_use",
  );

  if (toolUses.length > 0 && response.stop_reason !== "tool_use") {
    throw new LLMResponseIncompleteError("anthropic_tool_use_without_tool_stop");
  }

  return toolUses;
}

export function getVisibleAnthropicReasoning(
  blocks: readonly Anthropic.Messages.ContentBlock[],
): string[] {
  return blocks
    .filter((block): block is Anthropic.Messages.ThinkingBlock => block.type === "thinking")
    .map(block => block.thinking.trim())
    .filter(Boolean);
}

function getVisibleAnthropicText(
  blocks: readonly Anthropic.Messages.ContentBlock[],
): string[] {
  return blocks
    .filter((block): block is Anthropic.Messages.TextBlock => block.type === "text")
    .filter(block => Boolean(block.text))
    .map(block => block.text);
}

async function evaluateApproval(
  options: AnthropicToolExecutionOptions,
  response: Anthropic.Messages.Message,
  assistantMessage: Anthropic.Messages.MessageParam,
  toolUses: readonly Anthropic.Messages.ToolUseBlock[],
  contextMessages: readonly Anthropic.Messages.MessageParam[],

) {
  const runId = options.toolExecutionContext.runId;

  if (!runId || !options.approvalCoordinator)
    return null;

  return options.approvalCoordinator.evaluate({
    runId,
    userId: options.toolExecutionContext.userId,
    baseMessageCount: options.toolExecutionContext.executionSession ? 0 : options.baseMessageCount ?? 0,
    messages: contextMessages,
    response,
    assistantMessage,
    ...((options.toolExecutionContext.subagentCoordination || options.toolExecutionContext.subagentBudget) ? { continuationMessages: contextMessages.slice(options.messages.length) } : {}),
    calls: toolUses,
    context: options.toolExecutionContext,
  });
}

function toAssistantMessage(
  blocks: readonly Anthropic.Messages.ContentBlock[],
): Anthropic.Messages.MessageParam {
  return {
    role: "assistant",
    content: blocks.map(toInputContentBlock),
  };
}

function toInputContentBlock(
  block: Anthropic.Messages.ContentBlock,
): Anthropic.Messages.ContentBlockParam {
  switch (block.type) {
    case "text":
      return {
        type: "text",
        text: block.text,
        citations: block.citations,
      };
    case "thinking":
      return {
        type: "thinking",
        thinking: block.thinking,
        signature: block.signature,
      };
    case "redacted_thinking":
      return {
        type: "redacted_thinking",
        data: block.data,
      };
    case "tool_use":
      return {
        type: "tool_use",
        id: block.id,
        name: block.name,
        input: block.input,
        caller: block.caller,
      };
    default:
      throw new LLMResponseIncompleteError("unsupported_anthropic_content_block");
  }

}

async function executeToolUse(
  toolUse: Anthropic.Messages.ToolUseBlock,
  options: AnthropicToolExecutionOptions,
): Promise<ToolUseOutcome> {
  try {
    const output = await options.toolExecutor.execute({
      toolName: toolUse.name,
      toolArguments: JSON.stringify(toolUse.input),
      context: options.toolExecutionContext,
      providerToolCallId: toolUse.id,
      invocationProvider: options.provider,
    });

    return {
      status: "completed",
      result: output,
      resultBlock: {
        type: "tool_result",
        tool_use_id: toolUse.id,
        content: JSON.stringify(output),
      },
    };
  } catch (error) {
    if (isRunControlSignal(error) || isOperationCancelledError(error, options.toolExecutionContext.abortSignal)) {
      throw error;
    }

    options.loggerService.warn("Anthropic tool execution failed.", {
      toolName: sanitizedToolName(toolUse.name),
      category: sanitizedToolFailureCategory(error),
    });

    const failure = toModelVisibleToolFailure(error);

    return {
      status: "failed",
      result: failure,
      resultBlock: {
        type: "tool_result",
        tool_use_id: toolUse.id,
        content: JSON.stringify(failure),
        is_error: true,
      },
    };
  }

}

interface ToolUseOutcome {
  readonly status: "completed" | "failed";
  readonly result: unknown;
  readonly resultBlock: Anthropic.Messages.ToolResultBlockParam;
}

async function recordInvocation(
  options: AnthropicToolExecutionOptions,
  toolUse: Anthropic.Messages.ToolUseBlock,
  providerResponseId: string,
  status: "started" | "completed" | "failed",
  result?: unknown,
): Promise<ToolInvocationContentItem | null> {
  const runId = options.toolExecutionContext.runId;

  if (!runId || !options.toolInvocationService)
    return null;

  const input = {
    runId,
    userId: options.toolExecutionContext.userId,
    conversationId: options.toolExecutionContext.conversation?.id,
    provider: options.provider,
    providerResponseId,
    providerOutputItemId: toolUse.id,
    providerToolCallId: toolUse.id,
    functionName: toolUse.name,
    rawArguments: toJsonValue(toolUse.input),
    status,
  } as const;

  if (status === "started") {
    return options.toolInvocationService.recordProviderToolInvocation(input);
  }

  return options.toolInvocationService.updateProviderToolInvocation({
    ...input,
    rawResult: toJsonValue(result),
  });
}

function toJsonValue(value: unknown): RunApprovalJsonValue {
  if (value === undefined)
    return null;

  try {
    const serialized = JSON.stringify(value);

    return serialized === undefined ? null : JSON.parse(serialized) as RunApprovalJsonValue;
  } catch {
    return "[unserializable]";
  }

}
