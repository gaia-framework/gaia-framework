import type { ToolInvocationContentItem, ToolInvocationStatus } from "../../../../domain/models/messages/Message.js";
import type { ApprovalRequiredEvent } from "../../../../domain/models/messages/MessageEvent.js";
import type {
  RunApprovalCheckpoint,
  RunApprovalJsonValue,
  RunApprovalProvider,
  RunApprovalRequest,
  RunToolCallExecutionResult,
} from "../../../../domain/models/runs/RunApproval.js";
import type {
  ApprovalAwareToolCallCoordinator,
  ApprovalContinuationCodec,
  ApprovalToolCallEvent,
  ProviderToolCall,
  ProviderToolCallBatch,
  ProviderToolCallOutcome,
  ProviderToolCallResume,
} from "../../../../domain/services/runs/ApprovalAwareToolCallCoordinator.js";
import type { RunApprovalContinuationProtector } from "../../../../domain/ports/services/runs/RunApprovalContinuationProtector.js";
import type { RunApprovalService } from "../../../../domain/services/runs/RunApprovalService.js";
import type { ToolInvocationService } from "../../../../domain/services/tools/ToolInvocationService.js";
import type { ToolExecutor } from "../../../ai/tools/base/ToolExecutor.js";
import type { ToolProcessor } from "../../../ai/tools/processing/ToolProcessor.js";
import { isOperationCancelledError } from "../../../../domain/errors/OperationCancelledError.js";
import {
  ToolExecutionFailure,
  toModelVisibleToolFailure,
} from "../../../ai/tools/executors/ToolExecutionFailure.js";
import { ApprovalCheckpointToolExecutionCoordinator } from "./ApprovalCheckpointToolExecutionCoordinator.js";
import { settleToolBatch } from '../../../ai/tools/executors/SettleToolBatch.js';
import { assertExternalResume, beginExternalToolBatch, completeExternalResume } from '../../../../domain/services/runs/ProviderRunTurn.js';

const MAX_EXTERNAL_TOOL_OUTPUT_BYTES = 1_048_576;

export class ScopedApprovalAwareToolCallCoordinator<
  TContinuation,
> implements ApprovalAwareToolCallCoordinator<TContinuation> {
  private readonly providerKey: RunApprovalProvider;

  constructor(
    providerId: string,
    private readonly codec: ApprovalContinuationCodec<TContinuation>,
    private readonly runApprovalService: RunApprovalService,
    private readonly continuationProtector: RunApprovalContinuationProtector,
    private readonly toolProcessor: ToolProcessor,
    private readonly toolExecutor: ToolExecutor,
    private readonly toolInvocationService: ToolInvocationService,
  ) {
    this.providerKey = `external:${providerId}`;
  }

  async *execute(
    input: ProviderToolCallBatch<TContinuation>,
  ): AsyncIterable<ApprovalToolCallEvent<TContinuation>> {
    this.validateBatch(input.calls, input.selectedTools);
    throwIfAborted(input.abortSignal);

    beginExternalToolBatch(input.context);

    for (const call of input.calls) {
      yield {
        kind: "tool_invocation",
        toolInvocation: await this.recordInvocation(input, call, "started"),
      };
    }

    const continuationDelta = [...this.codec.encode(input.continuation)];

    continuationDelta.forEach(assertJsonValue);
    const approval = await this.runApprovalService.evaluateToolCallBatch({
      contextScope: input.context.contextScope,
      subagentBudget: input.context.subagentBudget,
      subagentCoordination: input.context.subagentCoordination,
      executionSession: input.context.executionSession,

      voiceTaskCoordination: input.context.voiceTaskCoordination,
      runId: input.runId,
      userId: input.userId,
      provider: this.providerKey,
      baseSnapshotRunId: input.runId,
      baseMessageCount: input.context.executionSession ? 0 : input.baseMessageCount,
      continuationDelta,
      continuationProtection: this.binding(input.model),
      toolCalls: input.calls.map(call => ({
        providerCallId: call.providerCallId,
        toolName: call.toolName,
        toolArguments: call.arguments,
      })),
    });

    if (approval.kind === "allow") {
      const results = await settleToolBatch(input.calls.map(call => this.executeUncheckpointed(call, input)));

      if (input.context.executionSession)
        await this.runApprovalService.completeVoiceToolBatch(input.runId, input.context.executionSession.authority);

      yield* this.emitTerminalInvocations(input, input.calls, results);
      yield {
        kind: "completed",
        continuation: input.continuation,
        outcomes: results.map(toOutcome),
      };

      return;
    }

    const execution = new ApprovalCheckpointToolExecutionCoordinator(
      this.runApprovalService,
      this.toolExecutor,
      input.abortSignal,
      toBoundedJsonValue,
    );
    const checkpoint = await execution.executePendingSafeToolCalls(
      approval.checkpoint,
      input.context,
    );

    for (const call of checkpoint.toolCalls) {
      yield {
        kind: "tool_invocation",
        toolInvocation: await this.recordCheckpointInvocation(input, call),
      };
    }

    yield {
      kind: "approval_required",
      event: toApprovalRequiredEvent(approval.approvalRequest, checkpoint, this.runApprovalService),
    };
  }

  async *resume(
    input: ProviderToolCallResume,
  ): AsyncIterable<ApprovalToolCallEvent<TContinuation>> {
    assertExternalResume(input.context, input.checkpoint.id);
    if (input.checkpoint.provider !== this.providerKey) {
      throw new Error("Approval checkpoint does not belong to this provider.");
    }

    this.validateBatch(
      input.checkpoint.toolCalls.map(call => ({
        providerCallId: call.providerCallId,
        toolName: call.toolName,
        arguments: call.toolArguments,
      })),
      input.selectedTools
    );
    throwIfAborted(input.abortSignal);

    const continuation = this.codec.decode(input.checkpoint.durableExecution
      ? await this.runApprovalService.resolveProviderContinuation(input.checkpoint, this.binding(input.model))
      : this.continuationProtector.unprotect({ checkpoint: input.checkpoint, binding: this.binding(input.model) }));
    const executing = await this.runApprovalService.markCheckpointExecuting(input.checkpoint.id, input.context.executionSession?.authority);
    const execution = new ApprovalCheckpointToolExecutionCoordinator(
      this.runApprovalService,
      this.toolExecutor,
      input.abortSignal,
      toBoundedJsonValue,
    );
    const resolution = await execution.resolveCheckpointToolCalls(executing, input.context);

    for (const call of resolution.checkpoint.toolCalls) {
      yield {
        kind: "tool_invocation",
        toolInvocation: await this.recordCheckpointInvocation({
          runId: executing.runId,
          userId: input.context.userId,
          context: input.context,
          providerResponseId: null,
        }, call),
      };
    }

    await this.runApprovalService.markCheckpointConsumed(executing.id, input.context.executionSession?.authority);
    completeExternalResume(input.context);

    yield {
      kind: "completed",
      continuation,
      outcomes: resolution.results.map(toOutcome),
    };
  }

  private binding(model: string) {
    return { version: 2, model, codecVersion: this.codec.version } as const;
  }

  private validateBatch(calls: readonly ProviderToolCall[], selectedTools: readonly { name: string }[]): void {
    if (calls.length === 0)
      throw new TypeError("Tool-call batch cannot be empty.");

    const selected = new Set(
      this.toolProcessor.getSchemasForTools(selectedTools).map(schema => schema.name),
    );
    const seen = new Set<string>();

    for (const call of calls) {
      if (!call.providerCallId || seen.has(call.providerCallId)) {
        throw new TypeError("Tool-call IDs must be nonempty and unique.");
      }

      seen.add(call.providerCallId);

      if (!selected.has(call.toolName)) {
        throw new TypeError("Provider requested a tool that was not selected.");
      }

      assertJsonValue(call.arguments);
    }
  }

  private async executeUncheckpointed(
    call: ProviderToolCall,
    input: ProviderToolCallBatch<TContinuation>,
  ): Promise<RunToolCallExecutionResult> {
    try {
      throwIfAborted(input.abortSignal);

      return {
        providerCallId: call.providerCallId,
        executionStatus: "succeeded",
        output: toBoundedJsonValue(await this.toolExecutor.execute({
          toolName: call.toolName,
          toolArguments: JSON.stringify(call.arguments),
          context: input.context,
          providerToolCallId: call.providerCallId,
          invocationProvider: this.providerKey,
        })),
      };
    } catch (error) {
      if (isOperationCancelledError(error, input.abortSignal))
        throw error;

      return {
        providerCallId: call.providerCallId,
        executionStatus: "failed",
        output: toJsonValue(toModelVisibleToolFailure(error)),
        error: "tool_execution_failed",
      };
    }
  }

  private async *emitTerminalInvocations(
    input: ProviderToolCallBatch<TContinuation>,
    calls: readonly ProviderToolCall[],
    results: readonly RunToolCallExecutionResult[],
  ): AsyncIterable<ApprovalToolCallEvent<TContinuation>> {
    const byId = new Map(results.map(result => [result.providerCallId, result]));

    for (const call of calls) {
      const result = byId.get(call.providerCallId);

      if (!result)
        throw new Error("Tool-call outcome is missing.");

      yield {
        kind: "tool_invocation",
        toolInvocation: await this.toolInvocationService.updateProviderToolInvocation({
          runId: input.runId,
          userId: input.userId,
          conversationId: input.context.conversation?.id,
          provider: this.providerKey,
          providerResponseId: input.providerResponseId,
          providerToolCallId: call.providerCallId,
          functionName: call.toolName,
          rawArguments: call.arguments,
          status: result.executionStatus === "succeeded" ? "completed" : "failed",
          rawResult: result.output ?? result.error ?? null,
        }),
      };
    }
  }

  private recordInvocation(
    input: Pick<ProviderToolCallBatch<TContinuation>, "runId" | "userId" | "context" | "providerResponseId">,
    call: ProviderToolCall,
    status: ToolInvocationStatus,
  ): Promise<ToolInvocationContentItem> {
    return this.toolInvocationService.recordProviderToolInvocation({
      runId: input.runId,
      userId: input.userId,
      conversationId: input.context.conversation?.id,
      provider: this.providerKey,
      providerResponseId: input.providerResponseId,
      providerToolCallId: call.providerCallId,
      functionName: call.toolName,
      rawArguments: call.arguments,
      status,
    });
  }

  private recordCheckpointInvocation(
    input: {
      runId: string;
      userId: string;
      context: ProviderToolCallBatch<TContinuation>["context"];
      providerResponseId?: string | null
    },
    call: RunApprovalCheckpoint["toolCalls"][number],
  ): Promise<ToolInvocationContentItem> {
    const status: ToolInvocationStatus = call.approvalRequired && call.approvalStatus === "pending"
      ? "requires_approval"
      : call.approvalRequired && call.approvalStatus === "rejected"
        ? "rejected"
        : call.executionStatus === "succeeded"
          ? "completed"
          : call.executionStatus === "pending" || call.executionStatus === "executing"
            ? "started"
            : "failed";

    return this.toolInvocationService.updateProviderToolInvocation({
      runId: input.runId,
      userId: input.userId,
      conversationId: input.context.conversation?.id,
      provider: this.providerKey,
      providerResponseId: input.providerResponseId,
      providerToolCallId: call.providerCallId,
      functionName: call.toolName,
      rawArguments: call.toolArguments,
      status,
      rawResult: call.output ?? call.error ?? null,
    });
  }
}

function toApprovalRequiredEvent(
  request: RunApprovalRequest,
  checkpoint: RunApprovalCheckpoint,
  service: RunApprovalService,
): ApprovalRequiredEvent {
  return {
    event: "approval.required",
    type: "approval.required",
    approvalRequestId: request.id,
    checkpointId: checkpoint.id,
    summary: request.summary,
    createdAt: request.createdAt.toISOString(),
    gatedToolCalls: request.gatedToolCalls,
    completedToolCalls: service.buildCompletedToolCalls(checkpoint),
  };
}

function toOutcome(result: RunToolCallExecutionResult): ProviderToolCallOutcome {
  const failure = readFailureMetadata(result.output);

  return {
    providerCallId: result.providerCallId,
    status: result.executionStatus === "succeeded" ? "completed" : result.executionStatus,
    output: result.output ?? result.error ?? null,
    retryable: result.executionStatus === "succeeded" ? false : failure.retryable,
    outcome: result.executionStatus === "succeeded" ? "completed" : failure.outcome,
  };
}

function assertJsonValue(value: RunApprovalJsonValue): void {
  if (!isJsonValue(value, new Set())) {
    throw new TypeError("Approval continuation and tool arguments must be JSON-safe.");
  }
}

function isJsonValue(value: unknown, ancestors: Set<object>): value is RunApprovalJsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return true;

  if (typeof value === "number")
    return Number.isFinite(value);

  if (typeof value !== "object")
    return false;

  if (ancestors.has(value))
    return false;

  ancestors.add(value);

  try {
    if (Array.isArray(value))
      return value.every(item => isJsonValue(item, ancestors));

    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
      return false;
    }

    return Object.values(value).every(item => isJsonValue(item, ancestors));
  } finally {
    ancestors.delete(value);
  }
}

function readFailureMetadata(value: RunApprovalJsonValue | undefined): {
  retryable: boolean;
  outcome: "not_executed" | "unknown";
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { retryable: false, outcome: "unknown" };
  }

  const error = value.error;

  if (!error || typeof error !== "object" || Array.isArray(error)) {
    return { retryable: false, outcome: "unknown" };
  }

  return {
    retryable: error.retryable === true,
    outcome: error.outcome === "not_executed" ? "not_executed" : "unknown",
  };
}

function toJsonValue(value: unknown): RunApprovalJsonValue {
  if (value === undefined)
    return null;

  const serialized = JSON.stringify(value);

  if (serialized === undefined)
    return null;

  return JSON.parse(serialized) as RunApprovalJsonValue;
}

function toBoundedJsonValue(value: unknown): RunApprovalJsonValue {
  if (value === undefined)
    return null;

  const serialized = JSON.stringify(value);

  if (serialized === undefined)
    return null;

  if (Buffer.byteLength(serialized, "utf8") > MAX_EXTERNAL_TOOL_OUTPUT_BYTES) {
    throw new ToolExecutionFailure(
      "tool_output_too_large",
      false,
      "unknown",
      "The tool completed without a safely deliverable result.",
    );
  }

  return JSON.parse(serialized) as RunApprovalJsonValue;
}

function throwIfAborted(signal?: AbortSignal | null): void {
  if (!signal?.aborted)
    return;

  throw signal.reason ?? new DOMException("Operation aborted", "AbortError");
}
