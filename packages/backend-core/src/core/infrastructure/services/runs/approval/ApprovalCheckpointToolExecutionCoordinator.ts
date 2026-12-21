import { recordTelemetry } from '../../../../domain/ports/metrics/recordTelemetry.js';
import { freshWorkspaceCommandClaim } from '../../../../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import { poolHeldCapacityMessage } from '../../../../../shared/domain/errors/WorkspaceCapacityFullError.js';
import { SubagentBudgetAdmissionSuspended } from '../../../../domain/errors/SubagentBudgetAdmissionSuspended.js';
import { RunRecoveryRequiredError } from '../../../../domain/errors/RunRecoveryRequiredError.js';
import { boundRunToolResult } from '../../../../domain/services/runs/RunToolResultContext.js';
import { projectWorkspaceGuiToolResult } from '../../../../domain/services/tools/WorkspaceGuiToolResultProjection.js';
import type { ToolExecutionContext } from "../../../../domain/models/tools/ToolExecutionContext.js";
import type {
  RunApprovalCheckpoint,
  RunApprovalJsonValue,
  RunToolCallCheckpoint,
  RunToolCallExecutionResult,
  RunApprovalProvider,
} from "../../../../domain/models/runs/RunApproval.js";
import type { RunApprovalService } from "../../../../domain/services/runs/RunApprovalService.js";
import type { ToolExecutor } from "../../../ai/tools/base/ToolExecutor.js";
import { isOperationCancelledError } from "../../../../domain/errors/OperationCancelledError.js";
import { toModelVisibleToolFailure } from "../../../ai/tools/executors/ToolExecutionFailure.js";
import { VoiceContextSuspended } from '../../../../domain/errors/VoiceContextSuspended.js';
import { SubagentWaitSuspended } from '../../../../domain/errors/SubagentWaitSuspended.js';

export interface ApprovalCheckpointResolution {
  readonly checkpoint: RunApprovalCheckpoint;
  readonly results: readonly RunToolCallExecutionResult[];
}

export class ApprovalCheckpointToolExecutionCoordinator {
  constructor(
    private readonly runApprovalService: RunApprovalService,
    private readonly toolExecutor: ToolExecutor,
    private readonly abortSignal?: AbortSignal | null,
    private readonly serializeOutput: (value: unknown) => RunApprovalJsonValue = toJsonValue,
    private readonly invocationProvider?: string,
  ) {}

  private claimSignal(context: ToolExecutionContext): AbortSignal | undefined {
    if (!this.abortSignal) return context.abortSignal;
    if (!context.abortSignal || this.abortSignal === context.abortSignal) return this.abortSignal;
    return AbortSignal.any([this.abortSignal, context.abortSignal]);
  }

  private resolveTerminalCheckpoint(
    checkpoint: RunApprovalCheckpoint, results: RunToolCallExecutionResult[], context: ToolExecutionContext,
  ): Promise<RunApprovalCheckpoint> {
    if (context.execution?.durable) return this.requireStoredCheckpoint(checkpoint);

    if (results.length === 0) return Promise.resolve(checkpoint);

    return this.runApprovalService.recordCheckpointToolCallResults(
      checkpoint.id, results, context.executionSession?.authority,
    );
  }

  async executePendingSafeToolCalls(
    checkpoint: RunApprovalCheckpoint,
    context: ToolExecutionContext,
  ): Promise<RunApprovalCheckpoint> {
    this.verifyCheckpointToolCallHashes(checkpoint);

    const pending = checkpoint.toolCalls.filter(call => (
      !call.approvalRequired && call.executionStatus === "pending"
    ));

    if (pending.length === 0)
      return checkpoint;

    const claimed = await this.runApprovalService.claimCheckpointToolCallsForExecution(
      checkpoint.id,
      pending.map(call => call.providerCallId),
      context.executionSession?.authority,
      this.claimSignal(context),
    );

    if (claimed.length === 0)
      return checkpoint;

    const results = await this.settleCalls(checkpoint.id, claimed.map(call => ({ id: call.providerCallId, work: this.executeCall(call, { ...context, ...(context.execution?.durable ? { checkpointClaimId: checkpoint.id, workspaceGuiFreshClaim: freshWorkspaceCommandClaim(checkpoint.id, checkpoint.runId, context.userId, call) } : {}) }, checkpoint.provider) })), context);

    return context.execution?.durable
      ? this.requireStoredCheckpoint(checkpoint)
      : this.runApprovalService.recordCheckpointToolCallResults(checkpoint.id, results, context.executionSession?.authority);
  }

  async resolveCheckpointToolCalls(
    checkpoint: RunApprovalCheckpoint,
    context: ToolExecutionContext,
  ): Promise<ApprovalCheckpointResolution> {
    this.verifyCheckpointToolCallHashes(checkpoint);

    const pending = checkpoint.toolCalls.filter(call => (
      call.executionStatus === "pending"
      && (!call.approvalRequired || call.approvalStatus === "approved")
    ));
    const claimed = pending.length === 0
      ? []
      : await this.runApprovalService.claimCheckpointToolCallsForExecution(
        checkpoint.id,
        pending.map(call => call.providerCallId),
        context.executionSession?.authority,
        this.claimSignal(context),
      );
    const claimedById = new Map(claimed.map(call => [call.providerCallId, call]));
    const newlyTerminal: RunToolCallExecutionResult[] = [];

    const results = await this.settleCalls(
      checkpoint.id,
      checkpoint.toolCalls.map(call => ({
        id: call.providerCallId,
        persist: toStoredResult(call) === null,
        work: (async () => {
          const stored = toStoredResult(call);

          if (stored) {
            recordTelemetry(() => this.toolExecutor.observeReplay?.(call.toolName, stored.executionStatus));
            return stored;
          }

          if (call.approvalRequired && call.approvalStatus === "rejected") {
            const rejected = rejectedToolCall(call.providerCallId);

            newlyTerminal.push(rejected);

            return rejected;
          }

          const claimedCall = claimedById.get(call.providerCallId);

          if (!claimedCall) {
            throw new RunRecoveryRequiredError();
          }

          const result = await this.executeCall(claimedCall, { ...context, ...(context.execution?.durable ? { checkpointClaimId: checkpoint.id, workspaceGuiFreshClaim: freshWorkspaceCommandClaim(checkpoint.id, checkpoint.runId, context.userId, claimedCall) } : {}) }, checkpoint.provider);
          newlyTerminal.push(result);

          return result;
        })()
      })),
      context,
    );

    const terminalCheckpoint = await this.resolveTerminalCheckpoint(checkpoint, newlyTerminal, context);

    const providerResults = await Promise.all(results.map(result =>
      this.projectProviderResult(terminalCheckpoint, result, context)));

    return { checkpoint: terminalCheckpoint, results: providerResults };
  }

  private async projectProviderResult(
    checkpoint: RunApprovalCheckpoint, result: RunToolCallExecutionResult, context: ToolExecutionContext,
  ): Promise<RunToolCallExecutionResult> {
    const call = checkpoint.toolCalls.find(item => item.providerCallId === result.providerCallId);
    if (!call) throw new RunRecoveryRequiredError();
    const durable = context.execution?.durable === true;
    const canonical = durable ? toStoredResult(call) : result;
    if (!canonical) throw new RunRecoveryRequiredError();
    if (canonical.executionStatus !== result.executionStatus) throw new RunRecoveryRequiredError();
    const projection = projectWorkspaceGuiToolResult(call.toolName, canonical);
    if (!durable) return projection.result;
    const reference = { runId: checkpoint.runId, checkpointId: checkpoint.id, providerCallId: result.providerCallId };
    const declined = context.executionSession?.declinedWorkspaceStart?.(checkpoint.id, call.providerCallId);
    const value = declined
      ? { runId: declined, runnerProvider: 'kubernetes', status: 'retained', outcome: 'not_executed', message: poolHeldCapacityMessage }
      : projection.result.output ?? null;
    const bounded = boundRunToolResult(value, reference);
    const output = await this.runApprovalService.resolveToolResult(bounded, context.userId);
    context.executionSession?.retainToolResults?.([{ reference, toolName: call.toolName, value: bounded === value ? output : value }]);

    return { ...projection.result, output };
  }

  private async settleCalls(
    checkpointId: string,
    calls: Array<{ id: string; persist?: boolean; work: Promise<RunToolCallExecutionResult> }>,
    context: ToolExecutionContext,
  ) {
    const settled = await Promise.allSettled(calls.map(async call => {
      const result = await call.work;

      if (context.execution?.durable && call.persist !== false) {
        await this.runApprovalService.recordCheckpointToolCallResults(checkpointId, [result], context.executionSession?.authority);
      }

      return result;
    }));
    const results = settled.flatMap(item => item.status === 'fulfilled' ? [item.value] : []);
    const failures = settled.filter(item => item.status === 'rejected');

    if (!failures.length)
      return results;
    // Do not lose completed siblings when one pre-admission call suspends.
    if (results.length && !context.execution?.durable)
      await this.runApprovalService.recordCheckpointToolCallResults(checkpointId, results, context.executionSession?.authority);

    const deferred = settled.flatMap((item, index) => item.status === 'rejected'
      && (item.reason instanceof VoiceContextSuspended || item.reason instanceof SubagentWaitSuspended
        || item.reason instanceof SubagentBudgetAdmissionSuspended) ? [calls[index].id] : []);

    if (deferred.length)
      await this.runApprovalService.deferCheckpointToolCalls(checkpointId, deferred, ...(context.executionSession ? [context.executionSession.authority] as const : []));

    throw failures.find(item => !(item.reason instanceof VoiceContextSuspended || item.reason instanceof SubagentWaitSuspended))?.reason ?? failures[0].reason;
  }

  private async requireStoredCheckpoint(checkpoint: RunApprovalCheckpoint): Promise<RunApprovalCheckpoint> {
    const stored = await this.runApprovalService.getActiveCheckpointForRun(checkpoint.runId);

    if (!stored || stored.id !== checkpoint.id) {
      throw new RunRecoveryRequiredError();
    }

    return stored;
  }

  verifyCheckpointToolCallHashes(checkpoint: RunApprovalCheckpoint): void {
    const seen = new Set<string>();

    for (const call of checkpoint.toolCalls) {
      if (seen.has(call.providerCallId)) {
        throw new Error("Approval checkpoint contains duplicate provider call IDs.");
      }

      seen.add(call.providerCallId);

      const expectedHash = checkpoint.durableExecution ? call.toolArgumentsStoredHash ?? call.toolArgumentsHash : call.toolArgumentsHash;

      if (this.runApprovalService.hashToolArguments(call.toolArguments) !== expectedHash) {
        throw new Error("Approval checkpoint arguments changed.");
      }
    }
  }

  private async executeCall(
    call: RunToolCallCheckpoint,
    context: ToolExecutionContext,
    provider: RunApprovalProvider,
  ): Promise<RunToolCallExecutionResult> {
    throwIfAborted(this.abortSignal);

    try {
      const output = await this.toolExecutor.execute({
        toolName: call.toolName,
        toolArguments: JSON.stringify(call.toolArguments),
        context,
        providerToolCallId: call.providerCallId,
        invocationProvider: this.invocationProvider ?? (provider === 'google_generate_content' ? 'google' : provider),
      });

      return {
        providerCallId: call.providerCallId,
        executionStatus: "succeeded",
        output: this.serializeOutput(output),
      };
    } catch (error) {
      if (error instanceof RunRecoveryRequiredError || isOperationCancelledError(error, this.abortSignal))
        throw error;

      const failure = this.serializeOutput(toModelVisibleToolFailure(error));

      return {
        providerCallId: call.providerCallId,
        executionStatus: "failed",
        output: failure,
        error: "tool_execution_failed",
      };
    }
  }
}

function rejectedToolCall(providerCallId: string): RunToolCallExecutionResult {
  return {
    providerCallId,
    executionStatus: "skipped",
    output: {
      ok: false,
      error: {
        code: "tool_approval_rejected",
        message: "The user rejected this tool call.",
        retryable: false,
        outcome: "not_executed",
      },
    },
    error: "tool_approval_rejected",
  };
}

function toStoredResult(call: RunToolCallCheckpoint): RunToolCallExecutionResult | null {
  if (
    call.executionStatus !== "succeeded"
    && call.executionStatus !== "failed"
    && call.executionStatus !== "skipped"
  ) {
    return null;
  }

  return {
    providerCallId: call.providerCallId,
    executionStatus: call.executionStatus,
    output: call.output,
    error: call.error,
  };
}

function throwIfAborted(abortSignal?: AbortSignal | null): void {
  if (!abortSignal?.aborted)
    return;

  throw abortSignal.reason ?? new DOMException("Operation aborted", "AbortError");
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
