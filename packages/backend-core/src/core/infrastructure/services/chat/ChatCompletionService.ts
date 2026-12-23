import { observeChatCompletion } from './InferenceObservation.js';
import { isRunControlSignal } from '../../ai/llm/execution/RunControlSignal.js';
import { inject, injectable } from "inversify";
import { chatCompletionUsage } from './ProviderRequestUsage.js';
import { settleToolBatch } from '../../ai/tools/executors/SettleToolBatch.js';
import { DefaultToolExecutor } from "../../ai/tools/executors/DefaultToolExecutor.js";
import { ChatCompletion } from "../../models/chat/completions/ChatCompletion.js";
import {
  ChatCompletionMessageCodec,
  ChatCompletionToolResult,
} from "../../models/chat/completions/ChatCompletionMessageCodec.js";
import { ChatCompletionRequest } from "../../models/chat/completions/ChatCompletionRequest.js";
import CoreTypes from "../../di/types.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { ToolReference } from "../../../domain/models/tools/ToolReference.js";
import { LLMSettings } from "../../../domain/models/llms/LLMSettings.js";
import { LLMResponseIncompleteError } from "../../../domain/errors/LLMResponseIncompleteError.js";
import {
  isOperationCancelledError,
  OperationCancelledError,
} from "../../../domain/errors/OperationCancelledError.js";
import type { ToolExecutionContext } from "../../../domain/models/tools/ToolExecutionContext.js";
import { createToolExecutionContext } from "../../../domain/services/tools/ToolExecutionContextPolicy.js";
import {
  sanitizedToolFailureCategory,
  sanitizedToolName,
  TOOL_CORRECTION_INSTRUCTION,
  ToolCallExecutionOutcome,
  toModelVisibleToolFailure,
} from "../../ai/tools/executors/ToolExecutionFailure.js";
import type { ApprovalRequiredEvent } from "../../../domain/models/messages/MessageEvent.js";
import type { ContentItem, ToolInvocationContentItem } from "../../../domain/models/messages/Message.js";
import type {
  RunApprovalCheckpoint,
  RunApprovalJsonValue,
} from "../../../domain/models/runs/RunApproval.js";
import type { RunApprovalService } from "../../../domain/services/runs/RunApprovalService.js";
import type { RunToolInvocationLifecycle } from "../../../domain/services/runs/RunToolInvocationLifecycle.js";
import type { ToolInvocationService } from "../../../domain/services/tools/ToolInvocationService.js";
import { optional } from "inversify";
import { ApprovalCheckpointToolExecutionCoordinator } from "../runs/approval/ApprovalCheckpointToolExecutionCoordinator.js";
import { ToolProcessor } from "../../ai/tools/processing/ToolProcessor.js";

export interface ChatCompletionCanonicalToolTurn {
  readonly assistant: ChatCompletion["choices"][number]["message"];
  readonly results: readonly ToolCallExecutionOutcome<ChatCompletionToolResult>[];
}

export type ChatCompletionToolTurnResult<TProviderMessage> =
  | {
    kind: "continued";
    messages: readonly TProviderMessage[];
    continuationTurns: readonly ChatCompletionCanonicalToolTurn[];
    remainingTools?: ToolReference[];
    toolInvocationContent?: readonly ToolInvocationContentItem[];
  }
  | { kind: "approval_required"; event: ApprovalRequiredEvent };

@injectable()
export class ChatCompletionService {
  getToolDefinitions(tools?: readonly ToolReference[] | null) {
    return this.toolProcessor.toTools(tools);
  }

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ToolExecutor) private readonly toolExecutor: DefaultToolExecutor,
    @inject(CoreTypes.ToolProcessor) private readonly toolProcessor: ToolProcessor,
    @inject(CoreTypes.RunApprovalService) @optional() private readonly runApprovalService?: RunApprovalService,
    @inject(CoreTypes.ToolInvocationService) @optional() private readonly toolInvocationService?: ToolInvocationService,
    @inject(CoreTypes.RunToolInvocationLifecycle) @optional() private readonly invocationLifecycle?: RunToolInvocationLifecycle,
  ) {}

  async getChatCompletion<TProviderMessage>(
    completionRequest: ChatCompletionRequest<TProviderMessage>,
    messages: readonly TProviderMessage[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    abortSignal?: AbortSignal | null,
    context?: ToolExecutionContext,
    telemetryModel = model,
  ): Promise<ChatCompletion> {
    this.loggerService.info('Initiating chat completion.');
    this.throwIfAborted(abortSignal);

    const completion = await observeChatCompletion(telemetryModel,
      () => completionRequest([...messages], model, tools, settings, abortSignal), abortSignal);

    await context?.onModelUsage?.(chatCompletionUsage(completion.usage));

    return completion;
  }

  async handleToolCompletionResponse<TProviderMessage>(
    chatCompletion: ChatCompletion,
    model: string,
    codec: ChatCompletionMessageCodec<TProviderMessage>,
    userId: string,
    conversationId?: string | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: ToolExecutionContext,
    invocationProvider = 'chat_completions',
  ): Promise<TProviderMessage[]> {
    const result = await this.handleApprovalAwareToolCompletionResponse(
      chatCompletion,
      model,
      codec,
      userId,
      conversationId,
      abortSignal,
      toolExecutionContext,
      undefined,
      undefined,
      0,
      [],
      invocationProvider,
    );

    if (result.kind !== "continued") {
      throw new Error("Approval-aware tool execution requires a Run context.");
    }

    return [...result.messages];
  }

  async handleApprovalAwareToolCompletionResponse<TProviderMessage>(
    chatCompletion: ChatCompletion,
    model: string,
    codec: ChatCompletionMessageCodec<TProviderMessage>,
    userId: string,
    conversationId?: string | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: ToolExecutionContext,
    runId?: string,
    selectedTools?: readonly ToolReference[] | null,
    baseMessageCount = 0,
    priorToolTurns: readonly ChatCompletionCanonicalToolTurn[] = [],
    invocationProvider = 'chat_completions',
  ): Promise<ChatCompletionToolTurnResult<TProviderMessage>> {
    const context = toolExecutionContext ?? createToolExecutionContext({
      userId,
      conversationId,
      abortSignal,
    });
    const choice = chatCompletion.choices[0];
    const responseMessage = choice?.message;

    if (!responseMessage?.tool_calls?.length) {
      throw new Error("Chat completion did not contain tool calls");
    }

    // Valid JSON in one call does not mean the provider finished the tool batch.
    if (choice.finish_reason === "length") {
      throw new LLMResponseIncompleteError("length");
    }

    if (runId) {
      this.assertSelectedCalls(responseMessage.tool_calls, selectedTools);

      await this.recordStartedInvocations(
        runId,
        userId,
        conversationId,
        responseMessage.tool_calls,
      );
    }

    const approvalResult = await this.evaluateApproval({
      responseMessage,
      model,
      runId,
      userId,
      selectedTools,
      baseMessageCount,
      priorToolTurns,
      context,
    });

    if (approvalResult)
      return approvalResult;

    const toolResults = await this.executeToolCalls(
      responseMessage.tool_calls,
      model.includes("gpt-4o"),
      context,
      abortSignal,
      invocationProvider,
    );

    const toolInvocationContent = runId
      ? await this.recordDirectInvocationResults(
        runId,
        userId,
        conversationId,
        responseMessage.tool_calls,
        toolResults,
      ) : [];

    await context.beforeModelContinuation?.();

    return {
      kind: "continued",
      messages: this.buildProviderMessages(codec, responseMessage, toolResults),
      continuationTurns: [{ assistant: responseMessage, results: toolResults }],
      toolInvocationContent,
    };
  }

  async resumeToolCompletionResponse<TProviderMessage>(
    checkpoint: RunApprovalCheckpoint,
    model: string,
    codec: ChatCompletionMessageCodec<TProviderMessage>,
    context: ToolExecutionContext,
    selectedTools: readonly ToolReference[] | null | undefined,
    abortSignal?: AbortSignal | null,
  ): Promise<ChatCompletionToolTurnResult<TProviderMessage>> {
    if (!this.runApprovalService || checkpoint.provider !== "chat_completions") {
      throw new Error("Chat Completions approval checkpoint is unavailable.");
    }

    const continuation = decodeChatCompletionContinuation(checkpoint.continuationDelta, model);
    const assistant = continuation.pendingAssistant;

    this.assertSelectedCheckpointTools(checkpoint, selectedTools);
    const rejected = await this.runApprovalService.getRejectedToolNames(checkpoint.runId);
    const remainingTools = rejected.size
      ? [...this.resolveSelectedFunctionNames(selectedTools)].filter(name => !rejected.has(name)).map(name => ({ name }))
      : undefined;

    const executing = await this.runApprovalService.markCheckpointExecuting(checkpoint.id, context.executionSession?.authority);
    const execution = new ApprovalCheckpointToolExecutionCoordinator(
      this.runApprovalService,
      this.toolExecutor,
      abortSignal,
      toJsonValue,
    );
    const resumedCallIds = executing.toolCalls
      .filter(call => call.approvalRequired || call.executionStatus === "pending"
        || call.executionStatus === "executing")
      .map(call => call.providerCallId);
    const resolution = await execution.resolveCheckpointToolCalls(executing, context);

    await this.recordCheckpointInvocations(resolution.checkpoint, context);
    await this.invocationLifecycle?.publishCheckpointResults(resolution.checkpoint, resumedCallIds);
    await this.runApprovalService.markCheckpointConsumed(executing.id, context.executionSession?.authority);

    const resumedTurn: ChatCompletionCanonicalToolTurn = {
      assistant,
      results: resolution.results.map((result) => ({
        callId: result.providerCallId,
        status: result.executionStatus === "succeeded" ? "completed" : "failed",
        output: createToolResult(
          requireToolCall(assistant, result.providerCallId),
          JSON.stringify(result.output ?? result.error ?? null),
        ),
      })),
    };
    const continuationTurns = [...continuation.completedTurns, resumedTurn];

    return {
      kind: "continued",
      messages: [
        ...(continuation.workingInput as TProviderMessage[] | undefined ?? []),
        ...continuationTurns.flatMap(turn => this.buildProviderMessages(codec, turn.assistant, turn.results)),
      ],
      continuationTurns,
      remainingTools,
    };
  }

  private async evaluateApproval(params: {
    responseMessage: ChatCompletion["choices"][number]["message"];
    model: string;
    runId?: string;
    userId: string;
    selectedTools?: readonly ToolReference[] | null;
    baseMessageCount: number;
    priorToolTurns: readonly ChatCompletionCanonicalToolTurn[];
    context: ToolExecutionContext;
  }): Promise<ChatCompletionToolTurnResult<never> | null> {
    const calls = params.responseMessage.tool_calls ?? [];

    if (!params.runId || !this.runApprovalService || calls.length === 0)
      return null;

    this.assertSelectedCalls(calls, params.selectedTools);
    const approval = await this.runApprovalService.evaluateToolCallBatch({
      contextScope: params.context.contextScope,
      subagentBudget: params.context.subagentBudget,
      subagentCoordination: params.context.subagentCoordination,
      executionSession: params.context.executionSession,

      voiceTaskCoordination: params.context.voiceTaskCoordination,
      runId: params.runId,
      userId: params.userId,
      provider: "chat_completions",
      baseSnapshotRunId: params.runId,
      baseMessageCount: params.context.execution?.durable ? 0 : params.baseMessageCount,
      continuationDelta: [
        {
          kind: "chat_completion_tool_turn_sequence",
          version: 1,
          model: params.model,
          completedTurns: toJsonValue(params.context.execution?.durable ? [] : params.priorToolTurns),
          ...(params.context.executionSession ? { workingInput: toJsonValue(params.context.executionSession.getPreparedInput()) } : {}),
          pendingAssistant: toJsonValue(params.responseMessage),
        }
      ],
      toolCalls: calls.map(call => ({
        providerCallId: call.id,
        toolName: call.function.name,
        toolArguments: parseToolArguments(call.function.arguments),
      })),
    });

    if (approval.kind === "allow")
      return null;

    const execution = new ApprovalCheckpointToolExecutionCoordinator(
      this.runApprovalService,
      this.toolExecutor,
      params.context.abortSignal,
      toJsonValue,
    );
    const checkpoint = await execution.executePendingSafeToolCalls(approval.checkpoint, params.context);
    const toolInvocations = await this.recordCheckpointInvocations(checkpoint, params.context);
    const contentItems: ContentItem[] = [
      ...(params.responseMessage.content?.trim()
        ? [
          {
            type: "intermediate_text" as const,
            contentItemId: "gaia_text_1",
            text: params.responseMessage.content,
          }
        ]
        : []),
      ...toolInvocations,
    ];

    return {
      kind: "approval_required",
      event: {
        event: "approval.required",
        type: "approval.required",
        approvalRequestId: approval.approvalRequest.id,
        checkpointId: checkpoint.id,
        summary: approval.approvalRequest.summary,
        createdAt: approval.approvalRequest.createdAt.toISOString(),
        toolInvocations,
        contentItems,
        gatedToolCalls: approval.approvalRequest.gatedToolCalls,
        completedToolCalls: this.runApprovalService.buildCompletedToolCalls(checkpoint),
      },
    };
  }

  private buildProviderMessages<TProviderMessage>(
    codec: ChatCompletionMessageCodec<TProviderMessage>,
    responseMessage: ChatCompletion["choices"][number]["message"],
    results: readonly ToolCallExecutionOutcome<ChatCompletionToolResult>[],
  ): readonly TProviderMessage[] {
    return [
      codec.createAssistantToolCallMessage(responseMessage),
      ...results.map(result => codec.createToolResultMessage(result.output)),
      ...(results.some(result => result.status === "failed")
        ? [codec.createUserMessage(TOOL_CORRECTION_INSTRUCTION)]
        : []),
    ];
  }

  private assertSelectedCalls(
    calls: NonNullable<ChatCompletion["choices"][number]["message"]["tool_calls"]>,
    selectedTools: readonly ToolReference[] | null | undefined,
  ): void {
    const selected = this.resolveSelectedFunctionNames(selectedTools);
    const seen = new Set<string>();

    for (const call of calls) {
      if (!call.id || seen.has(call.id)) {
        this.loggerService.warn('Invalid chat-completion tool batch.', {
          reason: call.id ? 'duplicate_call_id' : 'missing_call_id',
        });
        throw new Error("Chat completion returned duplicate tool-call IDs.");
      }

      seen.add(call.id);

      if (!selected.has(call.function.name)) {
        this.loggerService.warn('Invalid chat-completion tool batch.', { reason: 'unselected_tool' });
        throw new Error("Chat completion requested a tool that was not selected.");
      }
    }
  }

  private assertSelectedCheckpointTools(
    checkpoint: RunApprovalCheckpoint,
    selectedTools: readonly ToolReference[] | null | undefined,
  ): void {
    const selected = this.resolveSelectedFunctionNames(selectedTools);

    if (checkpoint.toolCalls.some(call => !selected.has(call.toolName))) {
      throw new Error("Approval checkpoint contains a tool that is no longer selected.");
    }
  }

  private resolveSelectedFunctionNames(
    selectedTools: readonly ToolReference[] | null | undefined,
  ): Set<string> {
    return new Set(
      this.toolProcessor.getSchemasForTools(selectedTools).map(schema => schema.name),
    );
  }

  private async recordCheckpointInvocations(
    checkpoint: RunApprovalCheckpoint,
    context: ToolExecutionContext,
  ): Promise<ToolInvocationContentItem[]> {
    if (!context.runId || !this.toolInvocationService)
      return [];

    return Promise.all(checkpoint.toolCalls.map(call => this.toolInvocationService!.updateProviderToolInvocation({
      runId: context.runId!,
      userId: context.userId,
      conversationId: context.conversation?.id,
      provider: "chat_completions",
      providerToolCallId: call.providerCallId,
      functionName: call.toolName,
      rawArguments: call.toolArguments,
      status: call.approvalRequired && call.approvalStatus === "pending"
        ? "requires_approval"
        : call.approvalRequired && call.approvalStatus === "rejected"
          ? "rejected"
          : call.executionStatus === "succeeded"
            ? "completed"
            : call.executionStatus === "pending" || call.executionStatus === "executing"
              ? "started"
              : "failed",
      rawResult: call.output ?? call.error ?? null,
    })));
  }

  private async recordStartedInvocations(
    runId: string,
    userId: string,
    conversationId: string | null | undefined,
    calls: NonNullable<ChatCompletion["choices"][number]["message"]["tool_calls"]>,
  ): Promise<void> {
    if (!this.toolInvocationService)
      return;

    await Promise.all(calls.map(call => this.toolInvocationService!.recordProviderToolInvocation({
      runId,
      userId,
      conversationId,
      provider: "chat_completions",
      providerToolCallId: call.id,
      functionName: call.function.name,
      rawArguments: parseToolArguments(call.function.arguments),
      status: "started",
    })));
  }

  private async recordDirectInvocationResults(
    runId: string,
    userId: string,
    conversationId: string | null | undefined,
    calls: NonNullable<ChatCompletion["choices"][number]["message"]["tool_calls"]>,
    results: readonly ToolCallExecutionOutcome<ChatCompletionToolResult>[],
  ): Promise<ToolInvocationContentItem[]> {
    if (!this.toolInvocationService)
      return [];

    const callsById = new Map(calls.map(call => [call.id, call]));

    return Promise.all(results.map(result => {
      const call = callsById.get(result.callId);

      if (!call)
        throw new Error("Chat Completions tool result has no matching call.");

      return this.toolInvocationService!.updateProviderToolInvocation({
        runId,
        userId,
        conversationId,
        provider: "chat_completions",
        providerToolCallId: result.callId,
        functionName: call.function.name,
        rawArguments: parseToolArguments(call.function.arguments),
        status: result.status === "completed" ? "completed" : "failed",
        rawResult: parseToolResult(result.output.content),
      });
    }));
  }

  private async executeToolCalls(
    toolCalls: NonNullable<ChatCompletion["choices"][number]["message"]["tool_calls"]>,
    runInParallel: boolean,
    context: ToolExecutionContext,
    abortSignal?: AbortSignal | null,
    invocationProvider = 'chat_completions',
  ): Promise<ToolCallExecutionOutcome<ChatCompletionToolResult>[]> {
    const execute = (toolCall: (typeof toolCalls)[number]) => this.executeToolCall(
      toolCall,
      context,
      abortSignal,
      invocationProvider,
    );

    if (runInParallel) {
      this.loggerService.info("Handling trusted chat-completion tool calls in parallel.");

      return settleToolBatch(toolCalls.map(execute));
    }

    this.loggerService.info("Handling trusted chat-completion tool calls in series.");

    const results: ToolCallExecutionOutcome<ChatCompletionToolResult>[] = [];

    for (const toolCall of toolCalls) {
      this.throwIfAborted(abortSignal);
      results.push(await execute(toolCall));
    }

    return results;
  }

  private async executeToolCall(
    toolCall: NonNullable<ChatCompletion["choices"][number]["message"]["tool_calls"]>[number],
    context: ToolExecutionContext,
    abortSignal?: AbortSignal | null,
    invocationProvider = 'chat_completions',
  ): Promise<ToolCallExecutionOutcome<ChatCompletionToolResult>> {
    try {
      this.throwIfAborted(abortSignal);

      const result = await this.toolExecutor.execute({
        toolName: toolCall.function.name,
        toolArguments: toolCall.function.arguments,
        context,
        providerToolCallId: toolCall.id,
        invocationProvider,
      });

      return {
        callId: toolCall.id,
        status: "completed",
        output: createToolResult(toolCall, JSON.stringify(result)),
      };
    } catch (error) {
      if (isRunControlSignal(error) || isOperationCancelledError(error, abortSignal))
        throw error;

      this.loggerService.error("Trusted chat-completion tool execution failed.", {
        toolName: sanitizedToolName(toolCall.function.name),
        category: sanitizedToolFailureCategory(error),
      });

      return {
        callId: toolCall.id,
        status: "failed",
        output: createToolResult(
          toolCall,
          JSON.stringify(toModelVisibleToolFailure(error)),
        ),
      };
    }
  }

  private throwIfAborted(abortSignal?: AbortSignal | null): void {
    if (!abortSignal?.aborted)
      return;

    throw new OperationCancelledError(
      typeof abortSignal.reason === "string"
        ? abortSignal.reason
        : "Chat completion aborted",
    );
  }
}

function createToolResult(
  toolCall: NonNullable<ChatCompletion["choices"][number]["message"]["tool_calls"]>[number],
  content: string,
): ChatCompletionToolResult {
  return {
    toolCallId: toolCall.id,
    toolName: toolCall.function.name,
    content,
  };
}

function parseToolArguments(value: string): RunApprovalJsonValue {
  try {
    return toJsonValue(JSON.parse(value));
  } catch {
    return value;
  }
}

function toJsonValue(value: unknown): RunApprovalJsonValue {
  if (value === undefined)
    return null;

  const serialized = JSON.stringify(value);

  return serialized === undefined ? null : JSON.parse(serialized) as RunApprovalJsonValue;
}

function parseToolResult(value: string): RunApprovalJsonValue {
  try {
    return toJsonValue(JSON.parse(value));
  } catch {
    return value;
  }
}

function decodeChatCompletionContinuation(
  values: readonly RunApprovalJsonValue[],
  model: string,
): {
  completedTurns: ChatCompletionCanonicalToolTurn[];
  workingInput?: RunApprovalJsonValue[];
  pendingAssistant: ChatCompletion["choices"][number]["message"];
} {
  const value = values[0];

  if (!value || typeof value !== "object" || Array.isArray(value) || value.model !== model) {
    throw new Error("Chat Completions approval continuation is invalid.");
  }

  if (value.kind === "chat_completion_tool_turn") {
    return {
      completedTurns: [],
      pendingAssistant: decodeAssistantToolTurn(value.assistant),
    };
  }

  if (value.kind !== "chat_completion_tool_turn_sequence" || value.version !== 1
    || !Array.isArray(value.completedTurns)) {
    throw new Error("Chat Completions approval continuation is invalid.");
  }

  return {
    ...(Array.isArray(value.workingInput) ? { workingInput: value.workingInput } : {}),
    completedTurns: value.completedTurns.map(decodeCompletedToolTurn),
    pendingAssistant: decodeAssistantToolTurn(value.pendingAssistant),
  };
}

function decodeCompletedToolTurn(value: RunApprovalJsonValue): ChatCompletionCanonicalToolTurn {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Array.isArray(value.results)) {
    throw new Error("Chat Completions completed tool turn is invalid.");
  }

  return {
    assistant: decodeAssistantToolTurn(value.assistant),
    results: value.results.map(decodeToolExecutionOutcome),
  };
}

function decodeToolExecutionOutcome(
  value: RunApprovalJsonValue,
): ToolCallExecutionOutcome<ChatCompletionToolResult> {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || typeof value.callId !== "string"
    || (value.status !== "completed" && value.status !== "failed")) {
    throw new Error("Chat Completions tool outcome is invalid.");
  }

  const output = value.output;

  if (!output || typeof output !== "object" || Array.isArray(output)
    || typeof output.toolCallId !== "string"
    || typeof output.toolName !== "string"
    || typeof output.content !== "string"
    || output.toolCallId !== value.callId) {
    throw new Error("Chat Completions tool result is invalid.");
  }

  return {
    callId: value.callId,
    status: value.status,
    output: {
      toolCallId: output.toolCallId,
      toolName: output.toolName,
      content: output.content,
    },
  };
}

function decodeAssistantToolTurn(
  assistant: RunApprovalJsonValue | undefined,
): ChatCompletion["choices"][number]["message"] {
  if (!assistant || typeof assistant !== "object" || Array.isArray(assistant)
    || assistant.role !== "assistant" || !Array.isArray(assistant.tool_calls)) {
    throw new Error("Chat Completions approval assistant turn is invalid.");
  }

  return assistant as unknown as ChatCompletion["choices"][number]["message"];
}

function requireToolCall(
  assistant: ChatCompletion["choices"][number]["message"],
  callId: string,
) {
  const call = assistant.tool_calls?.find(candidate => candidate.id === callId);

  if (!call)
    throw new Error("Chat Completions approval tool call is missing.");

  return call;
}

/** Restore saved working history while refreshing parent coordination instructions. */
export function restoreChatCompletionContext<T>(
  current: readonly T[], restored: readonly T[], checkpoint: RunApprovalCheckpoint, context?: ToolExecutionContext,
): T[] {
  if (!checkpoint.durableExecution) return [...current, ...restored];

  if (!context?.subagentCoordination) return [...restored];

  const instructions = current.filter(isInstructionMessage);

  return instructions.length ? [...instructions, ...restored.filter(item => !isInstructionMessage(item))] : [...restored];
}

function isInstructionMessage(value: unknown): boolean {
  return value !== null && typeof value === 'object' && 'role' in value
    && (value.role === 'system' || value.role === 'developer');
}
