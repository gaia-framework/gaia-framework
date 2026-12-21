import { observeToolStart, observingRun, recordOperation, startOperation } from '../../../../../shared/utils/diagnostics/RunOperations.js';
import { recordTelemetry } from '../../../../domain/ports/metrics/recordTelemetry.js';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { builtinToolCategory } from './ToolTelemetry.js';
import type { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import { bindResolvedFreshWorkspaceCommandClaim, consumeFreshWorkspaceRouteRefusal, freshWorkspaceCommandClaim } from '../../../../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import { SubagentBudgetAdmissionSuspended, isSubagentBudgetStateError } from '../../../../domain/errors/SubagentBudgetAdmissionSuspended.js';
import { RunRecoveryRequiredError } from '../../../../domain/errors/RunRecoveryRequiredError.js';
import { boundRunToolResult } from '../../../../domain/services/runs/RunToolResultContext.js';
import { projectWorkspaceGuiToolResultValue } from '../../../../domain/services/tools/WorkspaceGuiToolResultProjection.js';
import { measureLatency } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { injectable, inject, optional } from "inversify";
import type { VoiceRunGuard } from '../../../../domain/ports/services/runs/VoiceRunGuard.js';
import type { VoiceToolOperationService } from '../../../../domain/ports/services/runs/VoiceToolOperationService.js';
import type { RunApprovalService } from '../../../../domain/services/runs/RunApprovalService.js';
import type { SubagentRunCoordinator } from '../../../../domain/ports/services/runs/SubagentRunCoordinator.js';
import type { RunApprovalCheckpoint, RunApprovalJsonValue, RunToolCallCheckpoint } from '../../../../domain/models/runs/RunApproval.js';
import type { RunExecutionSession } from '../../../../domain/services/runs/RunExecutionSession.js';

import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import { ToolExecutor, ToolExecutorExecuteParams } from "../base/ToolExecutor.js";
import CoreTypes from "../../../di/types.js";
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { VoiceContextSuspended } from '../../../../domain/errors/VoiceContextSuspended.js';
import { SubagentWaitSuspended } from '../../../../domain/errors/SubagentWaitSuspended.js';
import { isOperationCancelledError } from '../../../../domain/errors/OperationCancelledError.js';
import {
  sanitizedToolFailureCategory,
  sanitizedToolName,
  ToolExecutionFailure,
  toModelVisibleToolFailure,
} from "./ToolExecutionFailure.js";

interface DurableToolExecution {
  session: RunExecutionSession;
  checkpoint: RunApprovalCheckpoint;
  call: RunToolCallCheckpoint;
  canonicalClaim: boolean;
}

/**
 * Service responsible for executing tools and logging the execution process.
 * Implements the `IToolExecutor` interface.
 * 
 * @class DefaultToolExecutor
 * @implements {ToolExecutor}
 */
@injectable()
export class DefaultToolExecutor implements ToolExecutor {
  constructor(
    @inject(CoreTypes.FunctionToolExecutor) private readonly functionToolExecutor: ToolExecutor,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.VoiceRunGuard) @optional() private readonly voiceGuard?: VoiceRunGuard,
    @inject(CoreTypes.VoiceToolOperationService) @optional() private readonly voiceOperations?: VoiceToolOperationService,
    @inject(CoreTypes.RunApprovalService) @optional() private readonly continuations?: RunApprovalService,
    @inject(CoreTypes.SubagentRunCoordinator) @optional() private readonly subagents?: SubagentRunCoordinator,
    @inject(CoreTypes.MetricsService) @optional() private readonly metrics?: MetricsService,
  ) {}

  observeReplay(toolName: string, status: 'succeeded' | 'failed' | 'skipped'): void {
    const { category, attributes } = toolTelemetry(toolName);
    recordOperation({ kind: 'tool', name: category, at: new Date().toISOString(), status: 'replayed_' + status });
    this.metrics?.incrementCounter('run_tool_replays_total', 1, { category, status });
    trace.getActiveSpan()?.addEvent('gaia.tool.replay', { category, status, ...attributes });
  }

  async execute(params: ToolExecutorExecuteParams): Promise<unknown> {
    if (!params.context.execution?.durable) {
      return this.executeCore(params);
    }

    const execution = await this.getDurableExecution(params);
    const { call } = execution;

    const status = call.executionStatus;
    if (status === 'succeeded' || status === 'failed' || status === 'skipped') {
      recordTelemetry(() => this.observeReplay(params.toolName, status));

      const stored = call.output ?? call.error ?? null;

      if (params.context.checkpointClaimId) return stored;

      return this.projectStoredResult(execution.checkpoint, call, execution.session, params.context.userId);
    }

    const freshClaim = await this.claimDurableToolCall(params, execution);
    const current = freshClaim ? { ...params, context: { ...params.context, workspaceGuiFreshClaim: freshClaim } } : params;
    return this.executeClaimedToolCall(current, execution);
  }

  private async getDurableExecution(params: ToolExecutorExecuteParams): Promise<DurableToolExecution> {
    const session = params.context.executionSession;
    const providerCallId = params.providerToolCallId ?? params.context.invocation?.providerToolCallId;
    const checkpoint = params.context.runId ? await this.continuations?.getActiveCheckpointForRun(params.context.runId) : undefined;
    const call = checkpoint?.toolCalls.find(item => item.providerCallId === providerCallId);

    if (!session || !checkpoint?.durableExecution || !call || call.toolName !== params.toolName) {
      throw new RunRecoveryRequiredError();
    }

    if (params.context.checkpointClaimId && params.context.checkpointClaimId !== checkpoint.id) {
      throw new RunRecoveryRequiredError();
    }

    const canonicalClaim = this.validateDurableArguments(params, checkpoint, call);

    return { session, checkpoint, call, canonicalClaim };
  }

  private validateDurableArguments(
    params: ToolExecutorExecuteParams,
    checkpoint: RunApprovalCheckpoint,
    call: RunToolCallCheckpoint,
  ): boolean {
    const argumentsValue = typeof params.toolArguments === 'string' ? JSON.parse(params.toolArguments) : params.toolArguments;
    const argumentsHash = this.continuations!.hashToolArguments(argumentsValue);
    const canonicalClaim = params.context.checkpointClaimId === checkpoint.id
      && call.toolArgumentsStoredHash !== undefined && argumentsHash === call.toolArgumentsStoredHash;

    if (argumentsHash !== call.toolArgumentsHash && !canonicalClaim) {
      throw new RunRecoveryRequiredError();
    }

    return canonicalClaim;
  }

  private async claimDurableToolCall(params: ToolExecutorExecuteParams, { checkpoint, call, session }: DurableToolExecution): Promise<object | undefined> {
    if (params.context.checkpointClaimId !== checkpoint.id) {
      const claimed = await this.continuations!.claimCheckpointToolCallsForExecution(
        checkpoint.id, [call.providerCallId], session.authority, params.context.abortSignal,
      );

      const current = claimed[0];
      if (claimed.length !== 1 || !current) throw new RunRecoveryRequiredError();
      return freshWorkspaceCommandClaim(checkpoint.id, checkpoint.runId, params.context.userId, current);
    } else if (call.executionStatus !== 'executing') {
      throw new RunRecoveryRequiredError();
    }
  }

  private async executeClaimedToolCall(
    params: ToolExecutorExecuteParams,
    { checkpoint, call, session, canonicalClaim }: DurableToolExecution,
  ): Promise<unknown> {
    let commandArguments: unknown;
    try {
      params.context.abortSignal?.throwIfAborted();
      const resolvedArguments = this.needsStoredArguments(call, canonicalClaim)
        ? await this.continuations!.resolveToolArguments(call.toolArguments, params.context.userId)
        : undefined;

      params.context.abortSignal?.throwIfAborted();
      commandArguments = resolvedArguments === undefined ? params.toolArguments : resolvedArguments;
      if (resolvedArguments !== undefined) bindResolvedFreshWorkspaceCommandClaim(params.context.workspaceGuiFreshClaim, {
        checkpointId: checkpoint.id, runId: checkpoint.runId, userId: params.context.userId,
        providerCallId: call.providerCallId, toolName: params.toolName,
      }, call.toolArguments, resolvedArguments);
      const dispatch = resolvedArguments === undefined
        ? params
        : { ...params, toolArguments: resolvedArguments };
      let dispatchedArgs: Readonly<Record<string, unknown>> | undefined;
      const result = await this.executeCore(params.onFreshToolResult
        ? { ...dispatch, onFreshToolResult: args => { dispatchedArgs = args; } } : dispatch);
      const output = JSON.parse(JSON.stringify(result ?? null)) as RunApprovalJsonValue;

      // The coordinator persists each original independently before projecting its provider result.
      if (params.context.checkpointClaimId) return result;
      const recorded = await this.continuations!.recordCheckpointToolCallResults(checkpoint.id, [{
        providerCallId: call.providerCallId, executionStatus: 'succeeded', output,
      }], session.authority);
      const stored = recorded.toolCalls.find(item => item.providerCallId === call.providerCallId);
      if (recorded.id !== checkpoint.id || recorded.runId !== checkpoint.runId || stored?.executionStatus !== 'succeeded'
        || stored.toolName !== call.toolName) throw new RunRecoveryRequiredError();
      if (dispatchedArgs) params.onFreshToolResult?.(dispatchedArgs);
      return await this.projectStoredResult(recorded, stored, session, params.context.userId);
    } catch (cause) {
      const error = consumeFreshWorkspaceRouteRefusal(cause, params.context.workspaceGuiFreshClaim, {
        checkpointId: checkpoint.id, runId: checkpoint.runId, userId: params.context.userId,
        providerCallId: call.providerCallId, toolName: params.toolName, toolArguments: commandArguments,
      }) ? new ToolExecutionFailure('computer_unavailable', true, 'not_executed',
        'The Computer connection is renewing. Issue a new tool call after it is ready.', { cause }) : cause;
      if (error instanceof ToolExecutionFailure && error.outcome === 'not_executed') {
        if (!params.context.checkpointClaimId) {
          await this.continuations!.recordCheckpointToolCallResults(checkpoint.id, [{
            providerCallId: call.providerCallId, executionStatus: 'failed',
            output: toModelVisibleToolFailure(error) as unknown as RunApprovalJsonValue, error: 'tool_execution_failed',
          }], session.authority);
        }
        throw error;
      }

      // A thrown or disconnected invocation is not proof that its side effect did not happen.
      if (isOperationCancelledError(error, params.context.abortSignal)) throw error;

      if (this.isSuspendedExecution(error)) throw error;

      throw new RunRecoveryRequiredError();
    }
  }

  private needsStoredArguments(call: RunToolCallCheckpoint, canonicalClaim: boolean): boolean {
    return canonicalClaim && call.toolArgumentsStoredHash !== call.toolArgumentsHash;
  }

  private async projectStoredResult(
    checkpoint: RunApprovalCheckpoint, call: RunToolCallCheckpoint, session: RunExecutionSession, userId: string,
  ): Promise<RunApprovalJsonValue> {
    const reference = { runId: checkpoint.runId, checkpointId: checkpoint.id, providerCallId: call.providerCallId };
    const value = projectWorkspaceGuiToolResultValue(call.toolName, call);
    const bounded = boundRunToolResult(value, reference);
    const output = await this.continuations!.resolveToolResult(bounded, userId);
    session.retainToolResults?.([{ reference, toolName: call.toolName, value: bounded === value ? output : value }]);
    return output;
  }

  private async executeCore(params: ToolExecutorExecuteParams): Promise<unknown> {
    const {
      toolName,
      toolArguments,
      context,
      providerToolCallId,
      imageData
    } = params;

    this.loggerService.info("Executing trusted function tool.", {
      toolName: sanitizedToolName(toolName),
    });

    let toolArgs: Record<string, unknown>;

    try {
      toolArgs = this.parseToolArguments(toolArguments);
    } catch (error) {
      return this.rejectInvalidToolArguments(params, error, toolName, context);
    }

    const timing = { runId: context.runId, toolCallId: providerToolCallId ?? context.invocation?.providerToolCallId };
    let operationId: string | undefined;
    let invoked = false;
    let persistingResult = false;

    try {
      if (this.isSubagentCall(context))
        await this.admitSubagentCall(params);

      if (context.runId) {
        await measureLatency(this.loggerService, 'tool.authority', timing, () => this.assertVoiceCurrent(params));
        toolArgs = await this.resolveCheckpointArguments(params, toolArgs);

        operationId = await this.beginVoiceOperation(params);

        // Claim persistence yields to other requests. Recheck corrections accepted during that write.
        if (operationId)
          await measureLatency(this.loggerService, 'tool.authority.recheck', { ...timing, operationId },
            () => this.assertVoiceCurrent(params, true));
      }

      // Only the adapter can supply the legacy video image, including after a checkpoint reload.
      if (toolName === 'generate_video') {
        const { _context: _untrusted, ...args } = toolArgs;
        toolArgs = imageData ? { ...args, _context: { imageData } } : args;
      }

      if (this.isSubagentCall(context))
        await this.subagents!.assertToolAllowed(context.runId!, context.userId, toolName);

      invoked = true;

      const result = await this.observeInvocation(params, () => measureLatency(
        this.loggerService, 'tool.invoke', { ...timing, operationId }, () => this.functionToolExecutor.execute({
          toolName,
          toolArguments: toolArgs,
          context,
          providerToolCallId,
          ...(params.invocationProvider ? { invocationProvider: params.invocationProvider } : {}),
          imageData,
        }),
      ));

      if (!operationId && this.isSubagentCall(context)) {
        persistingResult = true;
        await this.recordVoiceResult(params, result);
      }

      if (operationId) {
        persistingResult = true;

        await measureLatency(
          this.loggerService,
          'tool.persist',
          { ...timing, operationId },
          () => this.recordVoiceResult(params, result)
        );
        await measureLatency(this.loggerService, 'tool.operation.complete', { ...timing, operationId },
          () => this.voiceOperations?.finish(operationId!, 'completed'));

        operationId = undefined;
      }

      if (toolName === 'subagent_wait' && context.subagentCoordination && context.runId)
        await this.acknowledgeWaitResult(context.runId, context.userId, result);

      params.onFreshToolResult?.(toolArgs);
      return result;
    } catch (error) {
      return this.rejectToolExecution(params, error, { toolName, context, operationId, invoked, persistingResult });
    }
  }

  private async observeInvocation(params: ToolExecutorExecuteParams, invoke: () => Promise<unknown>): Promise<unknown> {
    const metrics = this.metrics;
    const { toolName } = params;
    if ((!metrics || metrics.isEnabled?.() === false) && !observingRun()) return this.completedToolResult(toolName, await invoke());

    const { category, attributes } = toolTelemetry(toolName);
    const timing = startOperation();
    const started = performance.now();

    return trace.getTracer('gaia.tools').startActiveSpan('execute_tool', {
      attributes: { 'gen_ai.operation.name': 'execute_tool', 'gaia.tool.category': category, ...attributes },
    }, async span => {
      let outcome = 'completed';

      try {
        observeToolStart(toolName);
        const result = this.completedToolResult(toolName, await invoke());
        recordTelemetry(() => {
          if (returnedToolError(toolName, category, result)) outcome = 'error';
        });
        return result;
      } catch (error) {
        if (this.isSuspendedExecution(error)) outcome = 'suspended';
        else if (isOperationCancelledError(error, params.context.abortSignal)) outcome = 'cancelled';
        else outcome = 'error';
        throw error;
      } finally {
        const elapsed = performance.now() - started;
        recordTelemetry(() => {
          span.setAttribute('gaia.outcome', outcome);
          if (outcome === 'error') span.setStatus({ code: SpanStatusCode.ERROR });
          span.end();
          recordOperation({ kind: 'tool', name: category, ...timing(), status: outcome });
          metrics?.incrementCounter('run_tool_invocations_total', 1, { category, outcome });
          metrics?.recordHistogram('run_tool_duration_ms', elapsed, { category, outcome });
        });
      }
    });
  }

  private async resolveCheckpointArguments(
    params: ToolExecutorExecuteParams,
    fallback: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    if (params.context.execution?.durable || params.context.voiceTaskCoordination !== true || !this.continuations)
      return fallback;

    const checkpoint = await this.continuations.getActiveCheckpointForRun(params.context.runId!);

    // Approval coordinators already supply their claimed checkpoint arguments.
    if (checkpoint && checkpoint.kind !== 'voice_context')
      return fallback;

    const providerCallId = params.providerToolCallId ?? params.context.invocation?.providerToolCallId;
    const call = checkpoint?.toolCalls.find(item => item.providerCallId === providerCallId);

    if (!call?.argumentsPrepared)
      return fallback;

    if (checkpoint?.kind !== 'voice_context' || checkpoint.runId !== params.context.runId
      || call.toolName !== params.toolName || !['pending', 'executing'].includes(call.executionStatus))
      throw new Error('Voice tool is missing its durable continuation');

    const args = call.toolArguments;

    if (this.continuations.hashToolArguments(args) !== call.toolArgumentsHash)
      throw new Error('Approval checkpoint arguments changed.');

    if (!args || typeof args !== 'object' || Array.isArray(args))
      throw new TypeError('Checkpoint tool arguments must be a JSON object');

    return { ...args };
  }

  private parseToolArguments(toolArguments: unknown): Record<string, unknown> {
    const parsed = typeof toolArguments === "string" ? JSON.parse(toolArguments) : toolArguments;

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new TypeError("Tool arguments must be a JSON object");
    }

    return parsed as Record<string, unknown>;
  }

  private async rejectInvalidToolArguments(params: ToolExecutorExecuteParams, error: unknown,
    toolName: string, context: ToolExecutorExecuteParams['context']): Promise<never> {
    this.loggerService.warn("Tool arguments could not be parsed.", {
      toolName: sanitizedToolName(toolName),
      category: "invalid_tool_arguments",
    });

    const failure = new ToolExecutionFailure(
      "invalid_tool_arguments",
      true,
      "not_executed",
      "The supplied tool arguments were invalid.",
      { cause: error },
    );

    if (context.voiceTaskCoordination === true || this.isSubagentCall(context))
      await this.recordVoiceResult(params, toModelVisibleToolFailure(failure), 'failed');

    throw failure;
  }

  private async beginVoiceOperation({ context, toolName, providerToolCallId }: ToolExecutorExecuteParams): Promise<string | undefined> {
    // Waiting reads child state and yields; it does not admit an external voice side effect.
    if (context.subagentCoordination && ['subagent_wait', 'subagent_inspect'].includes(toolName)) return undefined;

    const timing = { runId: context.runId, toolCallId: providerToolCallId ?? context.invocation?.providerToolCallId };

    return await measureLatency(this.loggerService, 'tool.operation.admit', timing,
      () => this.voiceOperations?.begin({
        runId: context.runId!, userId: context.userId, functionName: toolName,
        providerCallId: providerToolCallId ?? context.invocation?.providerToolCallId,
      }));
  }

  private budgetSuspension(error: unknown, invoked: boolean): SubagentBudgetAdmissionSuspended | undefined {
    if (error instanceof SubagentBudgetAdmissionSuspended) return error;

    return !invoked && isSubagentBudgetStateError(error) ? new SubagentBudgetAdmissionSuspended(error.code) : undefined;
  }

  private completedToolResult(toolName: string, toolResult: unknown): unknown {
    if (toolResult !== '' && !toolResult) {
      throw new Error(`Failed to execute function ${toolName}`);
    }

    return toolResult === '' ? 'Function tool executed successfully, no response...' : toolResult;
  }

  private async rejectToolExecution(params: ToolExecutorExecuteParams, error: unknown,
    { toolName, context, operationId, invoked, persistingResult }: {
      toolName: string; context: ToolExecutorExecuteParams['context']; operationId?: string;
      invoked: boolean; persistingResult: boolean;
    }): Promise<never> {
    if (operationId) {
      try {
        await this.voiceOperations?.finish(operationId, invoked ? 'uncertain' : 'not_executed');
      }
      catch { /* A failed claim write remains started, which also prohibits automatic replay. */ }
    }

    const budgetSuspension = this.budgetSuspension(error, invoked);

    if (budgetSuspension) {
      if (!context.checkpointClaimId) await this.deferCheckpointCall(params);

      throw budgetSuspension;
    }

    if (error instanceof SubagentWaitSuspended) {
      await this.deferCheckpointCall(params);

      throw error;
    }

    if (error instanceof VoiceContextSuspended && !invoked && !operationId && !context.checkpointClaimId)
      await this.deferCheckpointCall(params);

    if (error instanceof VoiceContextSuspended || error instanceof RunRecoveryRequiredError)
      throw error;

    if (!persistingResult && (context.voiceTaskCoordination === true || context.subagentCoordination === true || context.subagentBudget === true)
      && !isOperationCancelledError(error, context.abortSignal))
      await this.recordVoiceResult(params, toModelVisibleToolFailure(error), 'failed');

    this.loggerService.error("Function tool execution failed.", {
      toolName: sanitizedToolName(toolName),
      category: sanitizedToolFailureCategory(error),
    });

    throw error;
  }

  private isSuspendedExecution(error: unknown): boolean {
    return error instanceof RunRecoveryRequiredError || error instanceof SubagentWaitSuspended || error instanceof VoiceContextSuspended || error instanceof SubagentBudgetAdmissionSuspended;
  }

  private isSubagentCall(context: ToolExecutorExecuteParams['context']): boolean {
    return context.subagentCoordination === true || context.subagentBudget === true;
  }

  private async deferCheckpointCall(params: ToolExecutorExecuteParams): Promise<void> {
    const { context } = params;
    const checkpoint = context.runId ? await this.continuations?.getActiveCheckpointForRun(context.runId) : null;
    const callId = params.providerToolCallId ?? context.invocation?.providerToolCallId;

    if (checkpoint && callId)
      await this.continuations?.deferCheckpointToolCalls(checkpoint.id, [callId], ...(context.executionSession ? [context.executionSession.authority] as const : []));
  }

  private async recordVoiceResult(
    params: ToolExecutorExecuteParams,
    value: unknown,
    executionStatus: 'succeeded' | 'failed' = 'succeeded'
  ): Promise<void> {
    if (!params.context.runId || !this.continuations)
      return;

    const checkpoint = await this.continuations.getActiveCheckpointForRun(params.context.runId);

    if (checkpoint?.kind !== 'voice_context' && checkpoint?.kind !== 'subagent')
      return;

    const providerCallId = params.providerToolCallId ?? params.context.invocation?.providerToolCallId;
    const call = checkpoint.toolCalls.find(item => item.providerCallId === providerCallId);

    if (!call)
      throw new Error('Voice tool is missing its durable continuation');
    // A resumed call is owned by the checkpoint coordinator, which records its result.
    if (call.executionStatus !== 'pending' && params.context.subagentCoordination !== true && params.context.subagentBudget !== true)
      return;

    const output = JSON.parse(JSON.stringify(value ?? null)) as RunApprovalJsonValue;

    await this.continuations.recordCheckpointToolCallResults(checkpoint.id,
      [
        {
          providerCallId: call.providerCallId,
          executionStatus,
          output,
          ...(executionStatus === 'failed' ? { error: 'tool_execution_failed' } : {})
        }
      ], params.context.executionSession?.authority);
  }

  private async assertVoiceCurrent({ context }: ToolExecutorExecuteParams, afterAdmission = false): Promise<void> {
    if (!context.runId)
      return;

    try {
      await this.voiceGuard?.assertCurrent(context.runId, context.userId, { wait: true, signal: context.abortSignal, ...(afterAdmission ? { afterAdmission } : {}) });
    }
    catch (error) {
      if (!(error instanceof AppError))
        throw error;

      throw new ToolExecutionFailure(error.code ?? 'voice_task_blocked', false, 'not_executed', error.message, { cause: error });
    }
  }

  private async admitSubagentCall(params: ToolExecutorExecuteParams): Promise<void> {
    const runId = params.context.runId;

    if (!runId || !this.subagents) throw new Error('Subagent tool scope cannot be verified');

    await this.subagents.assertToolAllowed(runId, params.context.userId, params.toolName);
    const callId = params.providerToolCallId ?? params.context.invocation?.providerToolCallId;
    const checkpoint = runId ? await this.continuations?.getActiveCheckpointForRun(runId) : null;
    const call = checkpoint?.toolCalls.find(item => item.providerCallId === callId);

    if (!checkpoint || !call)
      throw new Error('Subagent tool is missing its durable continuation');

    if (call.executionStatus === 'pending') {
      const claimed = await this.continuations!.claimCheckpointToolCallsForExecution(checkpoint.id, [call.providerCallId], params.context.executionSession?.authority);
      if (claimed.length !== 1)
        throw new Error('Subagent tool call is unavailable');
    } else if (call.executionStatus !== 'executing') {
      throw new Error('Subagent tool call is already completed');
    }
  }

  private async acknowledgeWaitResult(runId: string, userId: string, result: unknown): Promise<void> {
    if (!result || typeof result !== 'object' || !('childRunIds' in result)
      || !Array.isArray(result.childRunIds) || !result.childRunIds.every(id => typeof id === 'string'))
      throw new Error('Subagent wait returned an invalid observation');
    await this.subagents?.acknowledgeJoinResults(runId, userId, result.childRunIds);
  }
}

function toolTelemetry(name: string) {
  const category = builtinToolCategory(name);
  return { category: category ?? 'other', attributes: category ? { 'gen_ai.tool.name': name } : {} };
}

// These GAIA adapters return { error: string } instead of throwing. Other tools own their result formats.
function returnedToolError(name: string, category: string, result: unknown): boolean {
  if (name !== 'approval_required_calculator' && category !== 'recall' && category !== 'run_result') return false;
  return !!result && typeof result === 'object' && typeof Object.getOwnPropertyDescriptor(result, 'error')?.value === 'string';
}
