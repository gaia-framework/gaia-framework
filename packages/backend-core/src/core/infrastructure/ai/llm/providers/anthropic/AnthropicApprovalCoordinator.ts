import type Anthropic from "@anthropic-ai/sdk";
import type { ApprovalRequiredEvent } from "../../../../../domain/models/messages/MessageEvent.js";
import type { ToolInvocationContentItem } from "../../../../../domain/models/messages/Message.js";
import type {
  RunApprovalCheckpoint,
  RunApprovalJsonValue,
  RunToolCallCheckpoint,
  RunToolCallExecutionResult,
} from "../../../../../domain/models/runs/RunApproval.js";
import type { ToolExecutionContext } from "../../../../../domain/models/tools/ToolExecutionContext.js";
import type { RunApprovalContinuationProtector } from "../../../../../domain/ports/services/runs/RunApprovalContinuationProtector.js";
import type { RunApprovalService } from "../../../../../domain/services/runs/RunApprovalService.js";
import type { ToolInvocationService } from "../../../../../domain/services/tools/ToolInvocationService.js";
import type { DefaultToolExecutor } from "../../../tools/executors/DefaultToolExecutor.js";
import { ApprovalCheckpointToolExecutionCoordinator } from "../../../../services/runs/approval/ApprovalCheckpointToolExecutionCoordinator.js";

export type AnthropicApprovalTransport = "direct" | "azure_foundry";

export interface AnthropicApprovalEvaluation {
  event: ApprovalRequiredEvent;
  toolInvocations: readonly ToolInvocationContentItem[];
}

export interface AnthropicApprovalResolution {
  messages: readonly Anthropic.Messages.MessageParam[];
  toolInvocations: readonly ToolInvocationContentItem[];
}

export class AnthropicApprovalCoordinator {
  private readonly executionCoordinator: ApprovalCheckpointToolExecutionCoordinator;

  constructor(
    private readonly runApprovalService: RunApprovalService,
    private readonly continuationProtector: RunApprovalContinuationProtector,
    private readonly toolExecutor: DefaultToolExecutor,
    private readonly transport: AnthropicApprovalTransport,
    private readonly model: string,
    private readonly providerLabel: "anthropic" | "azure_anthropic",
    private readonly toolInvocationService?: ToolInvocationService,
    private readonly abortSignal?: AbortSignal | null,
  ) {
    this.executionCoordinator = new ApprovalCheckpointToolExecutionCoordinator(
      runApprovalService,
      toolExecutor,
      abortSignal,
      toJsonValue,
      providerLabel,
    );
  }

  async evaluate(params: {
    runId: string;
    userId: string;
    baseMessageCount: number;
    response: Anthropic.Messages.Message;
    assistantMessage: Anthropic.Messages.MessageParam;
    continuationMessages?: readonly Anthropic.Messages.MessageParam[];
    messages?: readonly Anthropic.Messages.MessageParam[];

    calls: readonly Anthropic.Messages.ToolUseBlock[];
    context: ToolExecutionContext;
  }): Promise<AnthropicApprovalEvaluation | null> {
    if (params.context.executionSession && !params.messages) {
      throw new Error('Durable Anthropic continuation requires the full working input.');
    }

    const approval = await this.runApprovalService.evaluateToolCallBatch({
      contextScope: params.context.contextScope,
      subagentBudget: params.context.subagentBudget,
      subagentCoordination: params.context.subagentCoordination,
      executionSession: params.context.executionSession,

      voiceTaskCoordination: params.context.voiceTaskCoordination,
      runId: params.runId,
      userId: params.userId,
      provider: "anthropic_messages",
      baseSnapshotRunId: params.runId,
      baseMessageCount: params.baseMessageCount,
      continuationProtection: this.binding,
      continuationDelta: params.context.executionSession ? [{
        kind: 'anthropic_messages',
        messages: toJsonValue(params.messages),
      }] : [
        {
          kind: "anthropic_assistant_message",
          responseId: params.response.id,
          message: toJsonValue(params.assistantMessage),
          ...(params.continuationMessages ? { priorMessages: toJsonValue(params.continuationMessages.slice(0, -1)) } : {}),
        }
      ],
      toolCalls: params.calls.map(call => ({
        providerCallId: call.id,
        toolName: call.name,
        toolArguments: toJsonValue(call.input),
      })),
    });

    if (approval.kind === "allow")
      return null;

    const checkpoint = await this.executionCoordinator.executePendingSafeToolCalls(
      approval.checkpoint,
      params.context,
    );
    const toolInvocations = await this.recordPausedInvocations(checkpoint, params.context, params.response.id);

    return {
      event: {
        event: "approval.required",
        type: "approval.required",
        approvalRequestId: approval.approvalRequest.id,
        checkpointId: checkpoint.id,
        summary: approval.approvalRequest.summary,
        createdAt: approval.approvalRequest.createdAt.toISOString(),
        gatedToolCalls: approval.approvalRequest.gatedToolCalls.map(call => ({
          providerCallId: call.providerCallId,
          toolName: call.toolName,
          toolArgumentsHash: call.toolArgumentsHash,
          summary: call.summary,
          approvalCategory: call.approvalCategory,
          displayArguments: call.displayArguments,
          requestedPayloadPreview: call.requestedPayloadPreview,
        })),
        completedToolCalls: this.runApprovalService.buildCompletedToolCalls(checkpoint),
      },
      toolInvocations,
    };
  }

  async resume(
    checkpoint: RunApprovalCheckpoint,
    context: ToolExecutionContext,
  ): Promise<AnthropicApprovalResolution> {
    if (checkpoint.provider !== "anthropic_messages") {
      throw new Error("Approval checkpoint does not belong to Anthropic Messages.");
    }

    const continuation = checkpoint.durableExecution
      ? await this.runApprovalService.resolveProviderContinuation(checkpoint, this.binding)
      : this.continuationProtector.unprotect({ checkpoint, binding: this.binding });
    const messages = decodeContinuationMessages(continuation);
    const executing = await this.runApprovalService.markCheckpointExecuting(checkpoint.id, context.executionSession?.authority);

    const resolution = await this.executionCoordinator.resolveCheckpointToolCalls(executing, context);
    const results = resolution.results;
    const resultMessage = toToolResultMessage(results, executing.toolCalls);

    await this.runApprovalService.markCheckpointConsumed(executing.id, context.executionSession?.authority);

    return {
      messages: [...messages, resultMessage],

      toolInvocations: await this.recordTerminalInvocations(resolution.checkpoint, context),
    };
  }

  private get binding() {
    return { transport: this.transport, model: this.model } as const;
  }

  private async recordPausedInvocations(
    checkpoint: RunApprovalCheckpoint,
    context: ToolExecutionContext,
    providerResponseId: string,
  ): Promise<ToolInvocationContentItem[]> {
    if (!context.runId || !this.toolInvocationService)
      return [];

    return Promise.all(checkpoint.toolCalls.map(call => this.toolInvocationService!.updateProviderToolInvocation({
      runId: context.runId!,
      userId: context.userId,
      conversationId: context.conversation?.id,
      provider: this.providerLabel,
      providerResponseId,
      providerOutputItemId: call.providerCallId,
      providerToolCallId: call.providerCallId,
      functionName: call.toolName,
      rawArguments: call.toolArguments,
      status: call.approvalRequired ? "requires_approval" : toInvocationStatus(call),
      rawResult: call.output ?? call.error ?? null,
    })));
  }

  private async recordTerminalInvocations(
    checkpoint: RunApprovalCheckpoint,
    context: ToolExecutionContext,
  ): Promise<ToolInvocationContentItem[]> {
    if (!context.runId || !this.toolInvocationService)
      return [];

    return Promise.all(checkpoint.toolCalls.map(call => this.toolInvocationService!.updateProviderToolInvocation({
      runId: context.runId!,
      userId: context.userId,
      conversationId: context.conversation?.id,
      provider: this.providerLabel,
      providerToolCallId: call.providerCallId,
      functionName: call.toolName,
      rawArguments: call.toolArguments,
      status: toInvocationStatus(call),
      rawResult: call.output ?? call.error ?? null,
    })));
  }
}

function decodeContinuationMessages(values: readonly RunApprovalJsonValue[]): Anthropic.Messages.MessageParam[] {
  const entry = values[0];

  if (entry && typeof entry === 'object' && !Array.isArray(entry) && entry.kind === 'anthropic_messages') {
    if (!Array.isArray(entry.messages) || entry.messages.length === 0) {
      throw new Error('Anthropic durable continuation is invalid.');
    }

    return entry.messages as unknown as Anthropic.Messages.MessageParam[];
  }

  if (!entry || typeof entry !== "object" || Array.isArray(entry) || entry.kind !== "anthropic_assistant_message") {
    throw new Error("Anthropic approval continuation is invalid.");
  }

  const message = entry.message;

  if (!message || typeof message !== "object" || Array.isArray(message) || message.role !== "assistant") {
    throw new Error("Anthropic approval continuation message is invalid.");
  }

  const priorMessages = Array.isArray(entry.priorMessages)
    ? entry.priorMessages as unknown as Anthropic.Messages.MessageParam[] : [];

  return [...priorMessages, message as unknown as Anthropic.Messages.MessageParam];
}

function toToolResultMessage(
  results: readonly RunToolCallExecutionResult[],
  calls: readonly RunToolCallCheckpoint[],
): Anthropic.Messages.MessageParam {
  const resultsById = new Map(results.map(result => [result.providerCallId, result]));

  return {
    role: "user",
    content: calls.map(call => {
      const result = resultsById.get(call.providerCallId);

      if (!result)
        throw new Error("Anthropic approval tool result is missing.");

      const value = result.executionStatus === "succeeded"
        ? result.output ?? null
        : result.output ?? result.error ?? { error: "Tool call failed." };

      return {
        type: "tool_result",
        tool_use_id: call.providerCallId,
        content: JSON.stringify(value),
        ...(result.executionStatus === "succeeded" ? {} : { is_error: true }),
      };
    }),
  };
}

function toInvocationStatus(call: RunApprovalCheckpoint["toolCalls"][number]): "completed" | "failed" | "rejected" {
  if (call.approvalRequired && call.approvalStatus === "rejected")
    return "rejected";

  return call.executionStatus === "succeeded" ? "completed" : "failed";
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
