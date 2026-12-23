import { GEMINI_REPLAY_THOUGHT_SIGNATURE } from '../../../../../mappers/chat/google/GeminiChatMessageMapper.js';
import { getToolRoundBudget, type ToolRoundBudget } from '../../../../../../domain/services/runs/ToolRoundBudget.js';
import { randomUUID } from 'node:crypto';
import { openContextManagedStream, withContextOverflowRecovery } from '../../../execution/ContextOverflowRecovery.js';
import { settleToolBatch } from '../../../../tools/executors/SettleToolBatch.js';
import type {
  Content,
  FunctionCall,
  GenerateContentResponse,
  Part,
} from "@google/genai";
import { LLMResponseIncompleteError } from "../../../../../../domain/errors/LLMResponseIncompleteError.js";
import { createAIExecutionFailure } from "../../../../../../domain/errors/AIExecutionFailure.js";
import { isOperationCancelledError } from "../../../../../../domain/errors/OperationCancelledError.js";
import { isRunControlSignal } from '../../../execution/RunControlSignal.js';
import type { Message, MessageContentInput, ToolInvocationContentItem } from "../../../../../../domain/models/messages/Message.js";
import type { LLMFinalCandidateDecision } from "../../../../../../domain/ports/ai/llm/LLMProvider.js";
import type { ApprovalRequiredEvent } from "../../../../../../domain/models/messages/MessageEvent.js";
import type { ToolExecutionContext } from "../../../../../../domain/models/tools/ToolExecutionContext.js";
import type { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import type { ToolInvocationService } from "../../../../../../domain/services/tools/ToolInvocationService.js";
import type { DefaultToolExecutor } from "../../../../tools/executors/DefaultToolExecutor.js";
import {
  sanitizedToolFailureCategory,
  sanitizedToolName,
  TOOL_CORRECTION_INSTRUCTION,
  toModelVisibleToolFailure,
} from "../../../../tools/executors/ToolExecutionFailure.js";
import type { GoogleApprovalCoordinator } from "./GoogleApprovalCoordinator.js";
import { toGoogleJsonValue } from "./GoogleJsonValue.js";
import { appendRejectedFinalCandidateCorrection, retireRejectedFinalCandidatePair, type RejectedFinalCandidatePair } from '../../../context/RejectedFinalCandidateHistory.js';
import { googleUsage } from '../../../../../services/chat/ProviderRequestUsage.js';
import { hasGooglePhysicalUsage, markGooglePhysicalUsage } from '../GooglePhysicalRequestUsage.js';

interface GoogleToolExecutionOptions {
  readonly provider?: 'google' | 'vertex';
  readonly prepareContext?: (contents: readonly Content[]) => Promise<Content[]>;
  readonly maxIterations: number | null;
  readonly toolExecutionContext: ToolExecutionContext;
  readonly toolExecutor: DefaultToolExecutor;
  readonly toolInvocationService?: ToolInvocationService;
  readonly loggerService: LoggerService;
  readonly approvalCoordinator?: GoogleApprovalCoordinator;
  readonly baseMessageCount?: number;
  readonly beforeFinalCandidate?: (candidate: Content, remainingToolTurns: number) => Promise<LLMFinalCandidateDecision>;
  readonly requireCompleteOutput?: boolean;
  readonly voice?: { call: GoogleFunctionCall; allowAnswer: boolean } | { answer: string };
}

export interface GoogleBufferedToolLoopOptions extends GoogleToolExecutionOptions {
  readonly contents: readonly Content[];
  readonly request: (contents: readonly Content[]) => Promise<GenerateContentResponse>;
}

export interface GoogleStreamingToolLoopOptions extends GoogleToolExecutionOptions {
  readonly contents: readonly Content[];
  readonly request: (contents: readonly Content[]) => Promise<AsyncGenerator<GenerateContentResponse>>;
  readonly textContentItemId: string;
  readonly nextReasoningIndex?: number;
}

export type GoogleToolLoopUpdate =
  | { readonly kind: "text_delta"; readonly contentItemId: string; readonly delta: string }
  | { readonly kind: "reasoning_delta"; readonly contentItemId: string; readonly delta: string }
  | { readonly kind: "reasoning_done"; readonly contentItemId: string; readonly text: string }
  | { readonly kind: "reasoning_text"; readonly text: string }
  | { readonly kind: "tool_call"; readonly toolName: string }
  | { readonly kind: "tool_invocation"; readonly toolInvocation: ToolInvocationContentItem }
  | { readonly kind: "approval_required"; readonly event: ApprovalRequiredEvent }
  | { readonly kind: "completed"; readonly content: Content; readonly finalMessage?: Message<MessageContentInput> };

async function prepareGeneration(
  options: GoogleToolExecutionOptions,
  context: Content[],
  first: boolean,
): Promise<Content[]> {
  const { toolExecutionContext } = options;

  toolExecutionContext.abortSignal?.throwIfAborted();

  if (!first) await toolExecutionContext.beforeModelContinuation?.();

  const prepared = await options.prepareContext?.(context) ?? context;

  toolExecutionContext.abortSignal?.throwIfAborted();

  if (first) await toolExecutionContext.beforeFirstModelRequest?.();

  return prepared;
}

async function validateGoogleBufferedResponse(options: GoogleBufferedToolLoopOptions, response: GenerateContentResponse): Promise<void> {
  if (!hasGooglePhysicalUsage(response)) await options.toolExecutionContext.onModelUsage?.(googleUsage(response.usageMetadata));

  if (options.requireCompleteOutput || options.beforeFinalCandidate) ensureGoogleCompleteResponse(response);
}

export async function* streamGoogleBufferedToolLoop(
  options: GoogleBufferedToolLoopOptions,
): AsyncGenerator<GoogleToolLoopUpdate> {
  const visibleParts: Part[] = [];

  const budget = getToolRoundBudget(options.maxIterations, options.toolExecutionContext);
  const initial = yield* startGoogleToolLoop(options, budget);

  if (!initial) return;

  let context = initial;
  let rejectedPair: RejectedFinalCandidatePair<Content> | undefined;
  let firstRequest = true;

  while (true) {
    context = await prepareGeneration(options, context, firstRequest);
    firstRequest = false;

    const response = await withContextOverflowRecovery(options.toolExecutionContext, () => options.request(context),
      reduced => { context = [...reduced] as Content[]; });

    await validateGoogleBufferedResponse(options, response);

    const turn = requireGoogleTurn(response);

    context.push(turn.content);

    const visibleStart = visibleParts.length;

    visibleParts.push(...getVisibleParts(turn.content));

    for (const reasoning of getReasoningTexts(turn.content)) {
      yield { kind: "reasoning_text", text: reasoning };
    }

    if (turn.calls.length === 0) {
      const decision = await reviewFinalCandidate(options, toVisibleAssistantContent(visibleParts), budget.remaining);

      if (decision?.kind === 'continue') {
        budget.consume();
        discardCandidateText(visibleParts, visibleStart);

        const revision = appendGoogleRevision(context, turn.content, decision.instruction, rejectedPair);

        context = revision.history;
        rejectedPair = revision.pair;
        continue;
      }

      yield { kind: "completed", content: toVisibleAssistantContent(visibleParts),
        ...(decision ? { finalMessage: decision.message } : {}) };

      return;
    }

    budget.consume();
    context = retireRejectedFinalCandidatePair(context, rejectedPair);
    rejectedPair = undefined;

    const result = yield* processGoogleToolTurn(turn, context, options);

    if (!result) return;

    context.push(result.content);

  }

}

export async function* streamGoogleNativeToolLoop(
  options: GoogleStreamingToolLoopOptions,
): AsyncGenerator<GoogleToolLoopUpdate> {
  const visibleParts: Part[] = [];
  let reasoningIndex = options.nextReasoningIndex ?? 1;

  const budget = getToolRoundBudget(options.maxIterations, options.toolExecutionContext);
  const initial = yield* startGoogleToolLoop(options, budget);

  if (!initial) return;

  let context = initial;
  let rejectedPair: RejectedFinalCandidatePair<Content> | undefined;
  let firstRequest = true;

  while (true) {
    context = await prepareGeneration(options, context, firstRequest);
    firstRequest = false;

    const stream = await openContextManagedStream(options.toolExecutionContext, () => options.request(context),
      reduced => { context = [...reduced] as Content[]; });
    const reasoningContentItemId = `gaia_reasoning_${reasoningIndex++}`;
    const response = yield* readGoogleStream(stream, options, reasoningContentItemId);

    if (!hasGooglePhysicalUsage(response)) await options.toolExecutionContext.onModelUsage?.(googleUsage(response.usageMetadata));

    const turn = requireGoogleTurn(response);

    context.push(turn.content);

    const visibleStart = visibleParts.length;

    visibleParts.push(...getVisibleParts(turn.content));

    if (turn.calls.length === 0) {
      const decision = await reviewFinalCandidate(options, toVisibleAssistantContent(visibleParts), budget.remaining);

      if (decision?.kind === 'continue') {
        budget.consume();
        discardCandidateText(visibleParts, visibleStart);

        const revision = appendGoogleRevision(context, turn.content, decision.instruction, rejectedPair);

        context = revision.history;
        rejectedPair = revision.pair;
        continue;
      }

      yield { kind: "completed", content: toVisibleAssistantContent(visibleParts),
        ...(decision ? { finalMessage: decision.message } : {}) };

      return;
    }

    budget.consume();
    context = retireRejectedFinalCandidatePair(context, rejectedPair);
    rejectedPair = undefined;

    const result = yield* processGoogleToolTurn(turn, context, options);

    if (!result) return;

    context.push(result.content);

  }

}

function appendGoogleRevision(history: readonly Content[], candidate: Content, instruction: string,
  previous: RejectedFinalCandidatePair<Content> | undefined) {
  const eligible = (candidate.parts ?? []).every(part => Object.keys(part).every(key => ['text', 'thought', 'thoughtSignature'].includes(key)));
  const feedback: Content = { role: 'user', parts: [{ text: instruction }] };

  return appendRejectedFinalCandidateCorrection(history, feedback, previous, eligible);
}

async function* readGoogleStream(
  stream: AsyncGenerator<GenerateContentResponse>,
  options: GoogleStreamingToolLoopOptions,
  reasoningContentItemId: string,
): AsyncGenerator<GoogleToolLoopUpdate, GenerateContentResponse> {
  const responseParts: Part[] = [];
  const reasoningParts: string[] = [];
  let responseId: string | undefined;
  let promptFeedback: GenerateContentResponse["promptFeedback"];
  let finishReason: string | undefined;
  let usageMetadata: GenerateContentResponse['usageMetadata'];
  let physicalUsage = false;

  for await (const chunk of stream) {
    physicalUsage ||= hasGooglePhysicalUsage(chunk);
    responseId = chunk.responseId ?? responseId;
    usageMetadata = chunk.usageMetadata ?? usageMetadata;
    promptFeedback = chunk.promptFeedback ?? promptFeedback;

    const candidate = chunk.candidates?.[0];

    finishReason = candidate?.finishReason ?? finishReason;

    for (const part of candidate?.content?.parts ?? []) {
      responseParts.push(part);
      yield* googlePartUpdates(part, options, reasoningContentItemId, reasoningParts);
    }
  }

  const response = {
    responseId,
    usageMetadata,
    promptFeedback,
    candidates: [{ finishReason, content: { role: "model", parts: responseParts } }],
  } as GenerateContentResponse;

  if (options.requireCompleteOutput || options.beforeFinalCandidate) ensureGoogleCompleteResponse(response);

  if (reasoningParts.length > 0) {
    yield { kind: "reasoning_done", contentItemId: reasoningContentItemId, text: reasoningParts.join("") };
  }

  return physicalUsage ? markGooglePhysicalUsage(response) : response;
}

function* googlePartUpdates(
  part: Part,
  options: GoogleStreamingToolLoopOptions,
  reasoningContentItemId: string,
  reasoningParts: string[],
): Generator<GoogleToolLoopUpdate> {
  if (part.thought && part.text) {
    reasoningParts.push(part.text);

    if (!options.requireCompleteOutput)
      yield { kind: "reasoning_delta", contentItemId: reasoningContentItemId, delta: part.text };
  } else if (part.text && !options.beforeFinalCandidate && !options.requireCompleteOutput) {
    yield { kind: "text_delta", contentItemId: options.textContentItemId, delta: part.text };
  } else if (part.functionCall?.name && !options.requireCompleteOutput) {
    yield { kind: "tool_call", toolName: part.functionCall.name };
  }

}

interface GoogleTurn {
  readonly responseId: string;
  readonly content: Content;
  readonly calls: readonly GoogleFunctionCall[];
}

/** A validated voice proposal takes the normal approval path before any generation request. */
async function* startGoogleToolLoop(
  options: GoogleBufferedToolLoopOptions | GoogleStreamingToolLoopOptions,
  budget: ToolRoundBudget,
): AsyncGenerator<GoogleToolLoopUpdate, Content[] | null> {
  let context = [...options.contents];
  const { voice, toolExecutionContext, toolInvocationService } = options;

  if (!voice) return context;

  toolExecutionContext.abortSignal?.throwIfAborted();

  let answer: string | undefined;

  if ("call" in voice) {
    context = await options.prepareContext?.(context) ?? context;
    toolExecutionContext.abortSignal?.throwIfAborted();
    budget.consume();

    const { call } = voice;
    const content: Content = {
      role: "model",
      parts: [{
        thoughtSignature: GEMINI_REPLAY_THOUGHT_SIGNATURE,
        functionCall: { id: call.providerId, name: call.name, args: call.args },
      }],
    };

    context.push(content);

    const turn = { responseId: call.internalId, calls: [call], content };
    const result = yield* processGoogleToolTurn(turn, context, options);

    if (!result) return null;

    context.push(result.content);

    const invocation = result.completed;

    if (voice.allowAnswer && invocation?.status === "completed" && invocation.functionName === call.name) {
      answer = toolInvocationService?.readVoiceAnswer?.(invocation)
        ?? toolInvocationService?.readVoiceReceipt?.(invocation)?.confirmation;
    }
  } else {
    answer = voice.answer;
  }

  toolExecutionContext.abortSignal?.throwIfAborted();

  if (!answer) return context;

  const content: Content = { role: "model", parts: [{ text: answer }] };
  const decision = await reviewFinalCandidate(options, content, budget.remaining);

  if (decision?.kind === "continue") {
    budget.consume();
    context.push({ role: "user", parts: [{ text: decision.instruction }] });

    return context;
  }

  yield { kind: "completed", content, finalMessage: decision?.message };

  return null;
}

async function* processGoogleToolTurn(
  turn: GoogleTurn,
  context: readonly Content[],
  options: GoogleToolExecutionOptions,
): AsyncGenerator<GoogleToolLoopUpdate, { content: Content; completed?: ToolInvocationContentItem | null } | null> {
  yield* invocationUpdates(await recordStartedCalls(turn, options));

  options.toolExecutionContext.abortSignal?.throwIfAborted();

  const approval = await evaluateApproval(turn, context, options);

  if (approval) {
    yield* invocationUpdates(await recordApprovalInvocationUpdates(turn, approval, options));
    yield { kind: "approval_required", event: approval };

    return null;
  }

  options.toolExecutionContext.abortSignal?.throwIfAborted();

  const execution = await executeCalls(turn, options);

  yield* invocationUpdates(execution.terminal);

  const completed = execution.outcomes.length === 1 && execution.outcomes[0].status === "completed"
    ? execution.terminal[0] : undefined;

  return { content: toFunctionResponseContent(execution.outcomes), completed };
}

function* invocationUpdates(
  invocations: readonly (ToolInvocationContentItem | null)[],
): Generator<GoogleToolLoopUpdate> {
  for (const invocation of invocations) {
    if (invocation) yield { kind: "tool_invocation", toolInvocation: invocation };
  }

}

export interface GoogleFunctionCall {
  readonly internalId: string;
  readonly providerId?: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
}

interface GoogleCallOutcome {
  readonly call: GoogleFunctionCall;
  readonly status: "completed" | "failed";
  readonly result: unknown;
}

async function reviewFinalCandidate(options: GoogleToolExecutionOptions, candidate: Content, remaining: number): Promise<LLMFinalCandidateDecision | undefined> {
  options.toolExecutionContext.abortSignal?.throwIfAborted();

  const decision = await options.beforeFinalCandidate?.(candidate, remaining);

  options.toolExecutionContext.abortSignal?.throwIfAborted();

  if (decision?.kind === 'continue' && (remaining < 1 || !decision.instruction.trim() || decision.instruction.length > 16000)) {
    throw new LLMResponseIncompleteError('tool_call_limit_exceeded');
  }

  return decision;
}

function discardCandidateText(parts: Part[], start: number): void {
  const retained = parts.slice(start).filter(part => !part.text);

  parts.splice(start, parts.length - start, ...retained);
}

function ensureGoogleCompleteResponse(response: GenerateContentResponse): void {
  const candidate = response.candidates?.[0];
  const reason = candidate?.finishReason;

  if (reason === 'STOP') return;

  if (!reason) requireGoogleTurn(response);

  const failure = typeof reason === 'string' ? `google_${reason.toLowerCase()}` : 'google_missing_finish_reason';

  throw new LLMResponseIncompleteError(reason === 'MAX_TOKENS' ? 'max_output_tokens' : failure);
}

function requireGoogleTurn(response: GenerateContentResponse): GoogleTurn {
  const content = response.candidates?.[0]?.content;

  if (!content?.parts?.length) {
    if (response.promptFeedback) {
      throw createAIExecutionFailure("provider_request_rejected", response.promptFeedback);
    }

    throw new LLMResponseIncompleteError("google_response_missing_content");
  }

  // Optional native IDs may be absent; one parsed turn still needs a unique durable invocation namespace.
  const responseId = response.responseId ?? `google-response-${randomUUID()}`;
  const calls = content.parts
    .map(part => part.functionCall)
    .filter((call): call is FunctionCall => Boolean(call?.name))
    .map((call, index): GoogleFunctionCall => ({
      internalId: call.id ?? `${responseId}:call:${index}`,
      providerId: call.id,
      name: call.name!,
      args: call.args ?? {},
    }));

  return { responseId, content, calls };
}

async function executeCalls(
  turn: GoogleTurn,
  options: GoogleToolExecutionOptions,
): Promise<{
  terminal: Array<ToolInvocationContentItem | null>;
  outcomes: GoogleCallOutcome[];
}> {
  const outcomes = await settleToolBatch(turn.calls.map(call => executeCall(call, options)));
  const terminal = await Promise.all(outcomes.map(outcome => recordInvocation(
    options,
    outcome.call,
    turn.responseId,
    outcome.status,
    outcome.result,
  )));

  return { terminal, outcomes };
}

function recordStartedCalls(
  turn: GoogleTurn,
  options: GoogleToolExecutionOptions,
): Promise<Array<ToolInvocationContentItem | null>> {
  return Promise.all(turn.calls.map(call => recordInvocation(
    options,
    call,
    turn.responseId,
    "started",
  )));
}

function evaluateApproval(
  turn: GoogleTurn,
  context: readonly Content[],
  options: GoogleToolExecutionOptions,
): Promise<ApprovalRequiredEvent | null> {
  const runId = options.toolExecutionContext.runId;

  if (!runId || !options.approvalCoordinator)
    return Promise.resolve(null);

  return options.approvalCoordinator.evaluate({
    runId,
    userId: options.toolExecutionContext.userId,
    baseMessageCount: options.toolExecutionContext.executionSession ? 0 : options.baseMessageCount ?? 0,
    continuationContents: options.toolExecutionContext.executionSession ? context : context.slice(options.baseMessageCount ?? 0),
    calls: turn.calls,
    context: options.toolExecutionContext,
  });
}

async function recordApprovalInvocationUpdates(
  turn: GoogleTurn,
  event: ApprovalRequiredEvent,
  options: GoogleToolExecutionOptions,
): Promise<Array<ToolInvocationContentItem | null>> {
  const gated = new Set(event.gatedToolCalls.map(call => call.providerCallId));
  const completed = new Map((event.completedToolCalls ?? []).map(call => [call.providerCallId, call]));

  return Promise.all(turn.calls.map(call => {
    const completedCall = completed.get(call.internalId);

    if (completedCall) {
      return recordInvocation(
        options,
        call,
        turn.responseId,
        completedCall.executionStatus === "failed" ? "failed" : "completed",
        completedCall.outputPreview ?? completedCall.errorPreview,
      );
    }

    if (gated.has(call.internalId)) {
      return recordInvocation(options, call, turn.responseId, "requires_approval");
    }

    return Promise.resolve(null);
  }));
}

async function executeCall(
  call: GoogleFunctionCall,
  options: GoogleToolExecutionOptions,
): Promise<GoogleCallOutcome> {
  try {
    const result = await options.toolExecutor.execute({
      toolName: call.name,
      toolArguments: JSON.stringify(call.args),
      context: options.toolExecutionContext,
      providerToolCallId: call.internalId,
      invocationProvider: options.provider ?? 'google',
    });

    return { call, status: "completed", result };
  } catch (error) {
    if (isRunControlSignal(error) || isOperationCancelledError(error, options.toolExecutionContext.abortSignal)) {
      throw error;
    }

    options.loggerService.warn("Google tool execution failed.", {
      toolName: sanitizedToolName(call.name),
      category: sanitizedToolFailureCategory(error),
    });

    return {
      call,
      status: "failed",
      result: toModelVisibleToolFailure(error),
    };
  }

}

function toFunctionResponseContent(outcomes: readonly GoogleCallOutcome[]): Content {
  const parts: Part[] = outcomes.map(outcome => ({
    functionResponse: {
      id: outcome.call.providerId,
      name: outcome.call.name,
      response: outcome.status === "completed"
        ? { output: toGoogleJsonValue(outcome.result) }
        : { error: toGoogleJsonValue(outcome.result) },
    },
  }));

  if (outcomes.some(outcome => outcome.status === "failed")) {
    parts.push({ text: TOOL_CORRECTION_INSTRUCTION });
  }

  return { role: "user", parts };
}

function getReasoningTexts(content: Content): string[] {
  return (content.parts ?? [])
    .filter(part => part.thought && Boolean(part.text?.trim()))
    .map(part => part.text!.trim());
}

function getVisibleParts(content: Content): Part[] {
  return (content.parts ?? []).filter(part => (
    !part.thought && !part.functionCall && (Boolean(part.text) || Boolean(part.inlineData?.data))
  ));
}

function toVisibleAssistantContent(parts: readonly Part[]): Content {
  if (parts.length === 0) {
    throw new LLMResponseIncompleteError("google_response_missing_visible_content");
  }

  const merged: Part[] = [];

  for (const part of parts) {
    const previous = merged.at(-1);

    if (part.text && previous?.text) {
      previous.text += part.text;
    } else {
      merged.push({ ...part });
    }
  }

  return { role: "model", parts: merged };
}

async function recordInvocation(
  options: GoogleToolExecutionOptions,
  call: GoogleFunctionCall,
  providerResponseId: string,
  status: "started" | "requires_approval" | "completed" | "failed",
  result?: unknown,
): Promise<ToolInvocationContentItem | null> {
  const runId = options.toolExecutionContext.runId;

  if (!runId || !options.toolInvocationService)
    return null;

  const input = {
    runId,
    userId: options.toolExecutionContext.userId,
    conversationId: options.toolExecutionContext.conversation?.id,
    provider: options.provider ?? "google",
    providerResponseId,
    providerOutputItemId: call.internalId,
    providerToolCallId: call.internalId,
    functionName: call.name,
    rawArguments: toGoogleJsonValue(call.args),
    status,
  } as const;

  if (status === "started") {
    return options.toolInvocationService.recordProviderToolInvocation(input);
  }

  return options.toolInvocationService.updateProviderToolInvocation({
    ...input,
    rawResult: toGoogleJsonValue(result),
  });
}
