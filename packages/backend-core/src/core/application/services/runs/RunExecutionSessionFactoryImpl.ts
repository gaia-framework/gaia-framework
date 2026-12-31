import { WORKING_CONTEXT_SCOPE } from '../../../domain/services/media/ContentMediaPath.js';
import { recordTelemetry } from '../../../domain/ports/metrics/recordTelemetry.js';
import type { RunTraceContext } from '../../../domain/ports/services/runs/RunTraceContext.js';
import type { WorkspaceRun } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import { WorkspaceLifecycleBusyError } from '../../../../shared/domain/errors/WorkspaceLifecycleBusyError.js';
import { poolHeldCapacityMessage } from '../../../../shared/domain/errors/WorkspaceCapacityFullError.js';
import { RunContextManagementError } from '../../../domain/errors/RunContextManagementError.js';
import { measureLatency } from '../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import type { LoggerService } from '../../../domain/ports/services/LoggerService.js';
import { isDeepStrictEqual } from 'node:util';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import { inject, injectable, optional } from 'inversify';
import type { RunContinuationRepository } from '../../../domain/ports/repositories/runs/RunContinuationRepository.js';
import type { RunApprovalService } from '../../../domain/services/runs/RunApprovalService.js';
import type { RunExecutionSessionFactory, RunExecutionBinding, RunExecutionInputBoundary } from '../../../domain/services/runs/RunExecutionSession.js';
import type { RunApprovalContinuationProtector } from '../../../domain/ports/services/runs/RunApprovalContinuationProtector.js';
import type { ContentMediaService } from '../../../domain/ports/services/media/ContentMediaService.js';
import type { RunApprovalCheckpoint, RunApprovalJsonValue, RunApprovalProviderContinuationBinding } from '../../../domain/models/runs/RunApproval.js';
import { ToolRoundBudget } from '../../../domain/services/runs/ToolRoundBudget.js';
import { RunRecoveryRequiredError } from '../../../domain/errors/RunRecoveryRequiredError.js';
import { RunContextManager, type PreparedRunContext } from './RunContextManager.js';
import type { RunContextAdapter } from '../../../domain/ports/ai/llm/RunContextAdapter.js';
import { RunToolResultBudget } from './RunToolResultBudget.js';
import type { RetainedRunToolResult } from '../../../domain/services/runs/RunToolResultContext.js';
import CoreTypes from '../../../infrastructure/di/types.js';
import type { RunMediaArchiveRepository } from '../../../domain/ports/repositories/runs/RunMediaArchiveRepository.js';
import { RunMediaContext } from './RunMediaContext.js';
import { RunSteeringSource } from '../../../domain/services/runs/RunSteering.js';
import { RunSteeringInput } from './RunSteeringInput.js';
import type { MediaPageService } from '../../../domain/ports/services/media/MediaPageService.js';

@injectable()
export class RunExecutionSessionFactoryImpl implements RunExecutionSessionFactory {
  constructor(
    @inject(CoreTypes.RunContinuationRepository) private readonly repository: Pick<RunContinuationRepository, 'get' | 'save' | 'confirmUnchanged'>,
    @inject(CoreTypes.RunApprovalService) private readonly approvals: RunApprovalService,
    @inject(CoreTypes.RunApprovalContinuationProtector) private readonly protector: RunApprovalContinuationProtector,
    @inject(CoreTypes.ContentMediaService) private readonly media: ContentMediaService,
    @inject(CoreTypes.MetricsService) @optional() private readonly metrics?: MetricsService,
    @inject(CoreTypes.RunMediaArchiveRepository) @optional() private readonly mediaArchive?: RunMediaArchiveRepository,
    @inject(CoreTypes.MediaPageService) @optional() private readonly mediaPages?: MediaPageService,
    @inject(CoreTypes.LoggerService) @optional() private readonly logger?: LoggerService,
    @inject(SharedTypes.WorkspaceRunAppService) @optional() private readonly workspaces?: WorkspaceRunAppService,
    @inject(CoreTypes.RunTraceContext) @optional() private readonly traces?: RunTraceContext,
    @inject(RunSteeringSource) @optional() private readonly steeringSource?: RunSteeringSource,
  ) { }

  async create({
    authority, userId, settings, signal, onCompaction, onContextUsage, steeringConversation,
  }: Parameters<RunExecutionSessionFactory['create']>[0]) {
    if (settings.version !== undefined && settings.version !== 1) throw new RunRecoveryRequiredError();

    const readCurrent = () => Promise.all([this.repository.get(authority.runId), this.approvals.getActiveCheckpointForRun(authority.runId)]);
    const [previous, checkpoint] = await readCurrent();
    signal.throwIfAborted();
    const steering = steeringConversation && this.steeringSource
      ? new RunSteeringInput(this.steeringSource, {
        actor: userId, conversation: steeringConversation, runId: authority.runId,
      }, signal)
      : undefined;
    const refusedStarts = await this.requireAdmittedWorkspaceStarts(checkpoint, authority.runId, userId);
    const time = <T>(stage: string, operation: () => Promise<T>) =>
      measureLatency(this.logger, 'run.worker.context.' + stage, { runId: authority.runId }, operation);
    const toolRoundBudget = new ToolRoundBudget(settings.maxToolCallRounds,
      Math.max(previous?.rounds ?? 0, checkpoint?.consumedRounds ?? 0));
    // Progress is observational. Never retry a provider request because delivery failed.
    let compacting = false;
    const notify = async (state: 'compacting' | 'compacted' | 'skipped') => {
      compacting = state === 'compacting';
      try {
        await onCompaction?.(state);
      } catch {
        this.logger?.warn('Context progress unavailable', { runId: authority.runId });
      }
    };
    const reportBudget = async <T>(prepared: PreparedRunContext<T>, adapter?: RunContextAdapter<T>) => {
      if (!onContextUsage) return;
      try {
        const configured = settings.context?.contextWindowTokens;
        const limit = adapter?.contextWindowTokens;
        const windowTokens = configured === undefined ? limit : Math.min(configured, limit ?? configured);
        const inputTokens = prepared.inputTokens;
        if (!adapter || !windowTokens || prepared.countingSkipped || inputTokens === undefined) {
          await onContextUsage(null);
          return;
        }
        const reservedOutputTokens = adapter.reservedOutputTokens;
        await onContextUsage({
          inputTokens,
          windowTokens,
          reservedOutputTokens,
          usableTokens: windowTokens - reservedOutputTokens,
          accuracy: adapter.countAccuracy ?? 'estimated',
        });
      } catch {
        this.logger?.warn('Context measurement unavailable', { runId: authority.runId });
      }
    };
    const manager = new RunContextManager(onCompaction ? () => notify('compacting') : undefined);
    const resultBudget = new RunToolResultBudget();
    const retainedResults = new Map<string, RetainedRunToolResult>();
    const mediaContext = this.mediaArchive && settings.context?.mode === 'auto'
      ? new RunMediaContext(this.mediaArchive, this.media, authority, userId, signal, this.mediaPages) : undefined;
    let workspaceAdmissionError: Error | undefined;
    const verifyWorkspaceAdmission = async (active: RunApprovalCheckpoint | null) => {
      // A completed start retains its durable checkpoint until a successor is saved.
      // Park here before compaction or a provider call, so recovery consumes that same result.
      try {
        const currentRefusals = await this.requireAdmittedWorkspaceStarts(active, authority.runId, userId);
        if (currentRefusals.size && (active?.id !== checkpoint?.id ||
          [...currentRefusals].some(([callId, workspaceId]) => refusedStarts.get(callId) !== workspaceId))) {
          // The provider already constructed this request from the earlier queued result.
          // Rebuild its transient session once with the verified capacity decision.
          throw new WorkspaceLifecycleBusyError('Resuming after workspace admission changed');
        }
      } catch (error) {
        workspaceAdmissionError = error instanceof Error ? error : new RunRecoveryRequiredError();
        throw workspaceAdmissionError;
      }
    };
    let firstRequest = true;
    let externalProviderBinding: RunExecutionBinding | undefined;
    let inputBoundary: RunExecutionInputBoundary | undefined;
    let preparedInput: readonly unknown[] = [];
    let recoverContext: (() => Promise<readonly unknown[]>) | undefined;

    return {
      listMedia: (after?: string) => mediaContext?.list(after) ?? Promise.resolve({ error: 'media_unavailable' }),
      readMedia: (reference: string, pages?: readonly number[]) => mediaContext?.read(reference, pages) ?? Promise.resolve({ error: 'media_unavailable' }),
      recoverRejectedContext: () => {
        if (!recoverContext) throw new RunContextManagementError('input_too_large');

        return recoverContext();
      },
      retainToolResults: (results: readonly RetainedRunToolResult[]) => {
        for (const result of results) {
          if (result.reference.runId !== authority.runId) throw new RunRecoveryRequiredError();

          const previousResult = retainedResults.get(result.reference.providerCallId);

          if (previousResult && previousResult.reference.checkpointId !== result.reference.checkpointId) {
            throw new RunRecoveryRequiredError();
          }

          retainedResults.set(result.reference.providerCallId, result);
        }
      },
      prepareExternalTurn: async <T>(binding: RunExecutionBinding, messages: T[], resuming: boolean): Promise<T[]> => {
        signal.throwIfAborted();
        const [state, active] = await readCurrent();
        await verifyWorkspaceAdmission(active);
        // Older records have only the adapter's native binding. The adapter's next
        // prepareRequest or approval continuation verifies that original format.
        assertMatchingBinding(state?.externalProviderBinding, binding);
        externalProviderBinding = binding;

        const reuseMessages = () => {
          if (resuming) {
            if (checkpoint?.durableExecution && !state?.binding) throw new RunRecoveryRequiredError();
            return true;
          }
          // Native adapters restore their own encrypted input at the model boundary.
          return state?.workingContext && !state.canonicalProviderInput;
        };
        if (reuseMessages()) return messages;
        const sameBoundary = state?.checkpointId === checkpoint?.id
          && state?.inputBoundary?.checkpointId === inputBoundary?.checkpointId
          && state?.inputBoundary?.fingerprint === inputBoundary?.fingerprint;
        if (state?.inputBoundary && !inputBoundary && !checkpoint) throw new RunRecoveryRequiredError();
        const restore = state?.canonicalProviderInput && sameBoundary && state.workingContext;
        if (restore) {
          messages = await this.restoreContext<T>(restore, authority.runId, userId, binding);
        }
        const steer = steering
          ? await steering.read<T>(binding.provider, state?.steeringSequence ?? 0, active)
          : undefined;
        if (restore && !steer) {
          preparedInput = messages;
          return messages;
        }

        if (steer) messages = [...messages, steer.message];
        const saved = await this.protectContext(messages, authority.runId, userId, binding, signal);
        if (steer) signal.throwIfAborted();
        await this.repository.save({
          ...state, version: 1, runId: authority.runId, revision: state?.revision ?? 0,
          rounds: toolRoundBudget.consumed, compactions: state?.compactions ?? 0,
          binding, externalProviderBinding: binding, canonicalProviderInput: true, workingContext: saved.protectedInput,
          inputBoundary, checkpointId: checkpoint?.id,
          ...(steer && { steeringSequence: steer.sequence }),
        }, authority, saved.stored);
        if (steer) await steer.acknowledge();
        preparedInput = messages;
        return messages;
      },
      getPreparedInput: () => preparedInput,
      get workspaceAdmissionError() { return workspaceAdmissionError; },
      workspaceAdmissionNotice: refusedStarts.size
        ? `Workspace start declined for ${[...refusedStarts.values()].join(', ')}. ${poolHeldCapacityMessage}`
        : undefined,
      declinedWorkspaceStart: (checkpointId: string, providerCallId: string) =>
        checkpointId === checkpoint?.id ? refusedStarts.get(providerCallId) : undefined,
      authority,
      toolRoundBudget,
      setInputBoundary: (boundary: RunExecutionInputBoundary) => {
        if (!firstRequest || !boundary.checkpointId.trim() || !/^[a-f0-9]{64}$/.test(boundary.fingerprint))
          throw new RunRecoveryRequiredError();

        inputBoundary = { ...boundary };
      },
      assertBinding: async (binding: RunExecutionBinding) => {
        const state = await this.repository.get(authority.runId);

        if (!state?.canonicalProviderInput || checkpoint) assertMatchingBinding(state?.binding, binding);

        if (!state?.binding && (state?.workingContext || (await this.approvals.getActiveCheckpointForRun(authority.runId))?.durableExecution)) {
          throw new RunRecoveryRequiredError();
        }
      },
      prepareRequest: async <T>(binding: RunExecutionBinding, input: readonly T[], adapter?: RunContextAdapter<T>) => {
        // Local providers and SQLite can complete whole rounds in microtasks. Let lease
        // heartbeats and cancellation run before starting another model request.
        await yieldToEventLoop(undefined, { signal });
        signal.throwIfAborted();

        const [current, active] = await time('load', readCurrent);
        await verifyWorkspaceAdmission(active);
        let state = current ?? {
          version: 1 as const,
          revision: 0,
          runId: authority.runId,
          rounds: 0,
          compactions: 0,
        };

        if (!state.canonicalProviderInput) assertMatchingBinding(state.binding, binding);

        let candidate = input;
        const shouldRestore = () => {
          const sameBoundary = canonicalBoundary
            ? state.inputBoundary?.checkpointId === canonicalBoundary.checkpointId
            && state.inputBoundary.fingerprint === canonicalBoundary.fingerprint
            : !state.inputBoundary && state.checkpointId === active?.id;

          if (firstRequest && state.inputBoundary && !canonicalBoundary && !active) throw new RunRecoveryRequiredError();
          return firstRequest && !state.canonicalProviderInput && sameBoundary;
        };
        const canonicalBoundary = firstRequest ? inputBoundary : undefined;
        if (shouldRestore() && state.workingContext) {
          candidate = await this.restoreContext<T>(state.workingContext, authority.runId, userId, binding);
        }

        // Built-ins have a known wire format. External adapters must encode opaque
        // native inputs themselves after their canonical prepareExternalTurn.
        const readSteering = async () => {
          return steering && (!binding.provider.startsWith('external:') || adapter?.steeringUserMessage)
            ? await steering.read<T>(binding.provider, state.steeringSequence ?? 0, active,
              adapter?.steeringUserMessage?.bind(adapter))
            : undefined;
        };
        const steer = await readSteering();
        // Never commit a new delivery cursor in the pre-compaction recovery
        // snapshot. A retry must read the same batch if preparation fails.
        const needsInitial = (!state.workingContext && !state.binding) || state.canonicalProviderInput;
        if (steer && !needsInitial) candidate = [...candidate, steer.message];

        const projected = await resultBudget.prepare(candidate, [...retainedResults.values()],
          settings.context ?? { mode: 'disabled' }, adapter, signal);
        candidate = projected.items;

        let initialItems: RunApprovalJsonValue[] | undefined;
        const persistInitial = async () => {
          // Even the first compaction can fail transiently. Preserve its exact input
          // before contacting the provider so an authorized resume has a checkpoint.
          const initial = await this.protectContext(candidate, authority.runId, userId, binding, signal);

          state = await time('saveInitial', () => this.repository.save({
            ...state,
            binding,
            externalProviderBinding: externalProviderBinding ?? state.externalProviderBinding,
            checkpointId: active?.id,
            inputBoundary: canonicalBoundary,
            canonicalProviderInput: undefined,
            workingContext: initial.protectedInput,
            contextCountingSkips: state.contextCountingSkips ?? 0,
            appliedMediaReads: state.appliedMediaReads ?? (mediaContext && adapter ? [] : undefined),
            rounds: toolRoundBudget.consumed,
          }, authority, initial.stored));
          if (this.repository.confirmUnchanged) initialItems = structuredClone(initial.stored);
          if (steer) candidate = [...candidate, steer.message];
        };
        if (needsInitial) await persistInitial();

        const mediaPrepared = mediaContext && adapter ? await mediaContext.prepare(candidate, adapter, {
          protect: template => this.protector.protect({
            checkpointId: authority.runId, runId: authority.runId, provider: binding.provider,
            binding: protectionBinding(binding), continuationDelta: [template],
          }),
          unprotect: value => this.protector.unprotect({
            checkpoint: contextEnvelope(authority.runId, binding, value), binding: protectionBinding(binding),
          })[0],
        }, [...retainedResults.values()], state.appliedMediaReads ?? []) : undefined;

        candidate = mediaPrepared?.items ?? candidate;

        // Reopening or retiring media changes the request after tool-result budgeting.
        const measuredInputTokens = projected.inputTokens !== undefined && !(steer && needsInitial)
          && (!mediaPrepared || isDeepStrictEqual(candidate, projected.items))
          ? projected.inputTokens : undefined;
        const context = settings.context ?? { mode: 'disabled' as const };
        const startedAt = performance.now();
        const prepare = () => time('countAndCompact', () => settings.defaultContextBudget && context.mode === 'auto'
          ? manager.prepareDefault(candidate, context, adapter, signal, measuredInputTokens)
          : manager.prepare(candidate, context, adapter, signal, measuredInputTokens));
        const prepared = await (this.traces?.stage?.('context', prepare) ?? prepare());
        const elapsed = performance.now() - startedAt;

        const next = {
          ...state,
          ...(steer && { steeringSequence: steer.sequence }),
          binding,
          externalProviderBinding: externalProviderBinding ?? state.externalProviderBinding,
          checkpointId: active?.id,
          inputBoundary: canonicalBoundary,
          rounds: toolRoundBudget.consumed,
          compactions: state.compactions + Number(prepared.compacted),
          contextCountingSkips: (state.contextCountingSkips ?? 0) + Number(prepared.countingSkipped !== undefined),
          appliedMediaReads: mediaPrepared?.appliedReads ?? state.appliedMediaReads,
        };
        const persistPrepared = async () => {
          if (initialItems && this.repository.confirmUnchanged && isDeepStrictEqual(next, state)
            && isDeepStrictEqual(prepared.items, initialItems)) {
            await time('confirmUnchanged', () => this.repository.confirmUnchanged!(authority, state.revision));
          } else {
            await time('savePrepared', async () => {
              const { stored, protectedInput } = await this.protectContext(prepared.items, authority.runId, userId, binding, signal);
              if (steer) signal.throwIfAborted();
              return this.repository.save({ ...next, workingContext: protectedInput }, authority, stored);
            });
          }
          if (steer) await steer.acknowledge();
          if (compacting || prepared.compacted) await notify(prepared.compacted ? 'compacted' : 'skipped');
        };
        await persistPrepared();
        await reportBudget(prepared, adapter);
        recordTelemetry(() => this.recordContextMetrics(binding.provider, prepared, toolRoundBudget.consumed - state.rounds, elapsed));

        firstRequest = false;
        preparedInput = prepared.items;
        recoverContext = adapter ? async () => {
          signal.throwIfAborted();

          let latest = await this.repository.get(authority.runId);
          const boundary = `${active?.id ?? 'initial'}/${canonicalBoundary?.fingerprint ?? ''}/${toolRoundBudget.consumed}`;

          if (!latest || latest.contextRecoveryBoundary === boundary) throw new RunContextManagementError('input_too_large');

          // Record the attempt before making a summary request. A crash cannot
          // reopen an unlimited retry loop against the same rejected boundary.
          latest = await this.repository.save({ ...latest, contextRecoveryBoundary: boundary }, authority);

          const recoveryStart = performance.now();
          const recover = () => manager.recover(preparedInput as readonly T[], settings.context ?? { mode: 'disabled' }, adapter, signal);

          const reduced = await (this.traces?.stage?.('context_recovery', recover) ?? recover());
          const recoveryElapsed = performance.now() - recoveryStart;

          if (JSON.stringify(reduced.items) === JSON.stringify(preparedInput)) throw new RunContextManagementError('input_too_large');

          const saved = await this.protectContext(reduced.items, authority.runId, userId, binding, signal);

          await this.repository.save({ ...latest, workingContext: saved.protectedInput,
            compactions: latest.compactions + Number(reduced.compacted),
            contextCountingSkips: (latest.contextCountingSkips ?? 0) + Number(reduced.countingSkipped !== undefined),
          }, authority, saved.stored);
          if (compacting || reduced.compacted) await notify(reduced.compacted ? 'compacted' : 'skipped');
          await reportBudget(reduced, adapter);
          recordTelemetry(() => this.recordContextMetrics(binding.provider, reduced, 0, recoveryElapsed));
          preparedInput = reduced.items;

          return reduced.items;
        } : undefined;
        retainedResults.clear();

        return prepared.items;
      },
    };
  }

  private recordContextMetrics(provider: RunExecutionBinding['provider'], prepared: PreparedRunContext<unknown>, completedRounds: number, elapsed: number) {
    this.traces?.observeContext?.(prepared);
    if (prepared.countingSkipped) {
      this.metrics?.incrementCounter('run_context_count_skips_total', 1, { provider, reason: prepared.countingSkipped });
    }

    this.metrics?.incrementCounter('run_tool_rounds_total', Math.max(0, completedRounds), { provider });

    if (prepared.compacted) {
      this.metrics?.incrementCounter('run_context_compactions_total', 1, { provider });
      this.metrics?.recordHistogram('run_context_compaction_duration_ms', elapsed, { provider });
    }

    if (prepared.inputTokens !== undefined) {
      this.metrics?.recordHistogram('run_context_input_tokens', prepared.inputTokens, { provider });
    }
  }

  private async requireAdmittedWorkspaceStarts(checkpoint: RunApprovalCheckpoint | null, parentRunId: string, userId: string) {
    const refused = new Map<string, string>();
    if (!checkpoint?.durableExecution) return refused;

    for (const call of checkpoint.toolCalls) {
      const receipt = queuedWorkspaceStartReceipt(call);
      if (!receipt) continue;
      if (checkpoint.runId !== parentRunId || typeof receipt.runId !== 'string') throw new RunRecoveryRequiredError();

      const workspace = await this.workspaces?.getRun(receipt.runId);
      if (!workspace?.durable || workspace.id !== receipt.runId || workspace.runnerProvider !== 'kubernetes'
        || workspace.userId !== userId || workspace.parentRunId !== parentRunId) throw new RunRecoveryRequiredError();

      if (workspace.status === 'queued' || workspace.status === 'starting') {
        throw new WorkspaceLifecycleBusyError('Waiting for Kubernetes workspace capacity');
      }
      if (wasRefusedForHeldCapacity(workspace)) {
        // The original queue receipt remains true of that earlier instant. Tell the
        // resumed model its terminal admission outcome without issuing a second start.
        refused.set(call.providerCallId, workspace.id);
        continue;
      }
      if (workspace.status !== 'running' || !workspace.runnerId) throw new RunRecoveryRequiredError();
    }
    return refused;
  }

  private async restoreContext<T>(workingContext: RunApprovalJsonValue[], runId: string, userId: string, binding: RunExecutionBinding): Promise<T[]> {
    let restored: RunApprovalJsonValue[];

    try {
      restored = this.protector.unprotect({
        checkpoint: contextEnvelope(runId, binding, workingContext),
        binding: protectionBinding(binding),
      });
    } catch {
      throw new RunContextManagementError('continuation_unavailable');
    }

    return await this.media.resolveStructuredMedia(restored, 'model_input', userId) as T[];
  }

  private async protectContext(
    items: readonly unknown[], runId: string, userId: string, binding: RunExecutionBinding, signal: AbortSignal,
  ) {
    const stored = await this.media.storeStructuredMedia(items, {
      userId, runId, scope: WORKING_CONTEXT_SCOPE, listed: false, abortSignal: signal,
    }) as RunApprovalJsonValue[];
    const protectedInput = this.protector.protect({
      checkpointId: runId,
      runId,
      provider: binding.provider,
      binding: protectionBinding(binding),
      continuationDelta: stored,
    });

    return { stored, protectedInput };
  }
}

function queuedWorkspaceStartReceipt(call: RunApprovalCheckpoint['toolCalls'][number]) {
  if (call.toolName !== 'workspace_run_start' || call.executionStatus !== 'succeeded') return;
  const receipt = call.output;
  if (receipt && typeof receipt === 'object' && !Array.isArray(receipt)
    && receipt.runnerProvider === 'kubernetes' && receipt.status === 'queued') return receipt;
}

function wasRefusedForHeldCapacity(workspace: WorkspaceRun): boolean {
  return workspace.status === 'retained' && workspace.generation === 0 && !workspace.runnerId
    && workspace.storageProvisioned === false && workspace.lastError === poolHeldCapacityMessage;
}

function assertMatchingBinding(previous: RunExecutionBinding | undefined, current: RunExecutionBinding): void {
  if (previous && (previous.provider !== current.provider || previous.model !== current.model
    || previous.codecVersion !== current.codecVersion || previous.transportIdentity !== current.transportIdentity)) {
    throw new RunRecoveryRequiredError();
  }
}

function protectionBinding(binding: RunExecutionBinding): RunApprovalProviderContinuationBinding {
  return binding.transportIdentity
    ? {
      version: 3,
      model: binding.model,
      codecVersion: binding.codecVersion,
      transportIdentity: binding.transportIdentity
    }
    : { version: 2, model: binding.model, codecVersion: binding.codecVersion };
}

function contextEnvelope(runId: string, binding: RunExecutionBinding, continuationDelta: RunApprovalJsonValue[]): RunApprovalCheckpoint {
  return {
    id: runId,
    runId,
    approvalRequestId: null,
    kind: 'execution',
    provider: binding.provider,
    status: 'executing',
    baseSnapshotRunId: runId,
    baseMessageCount: 0,
    continuationDelta,
    toolCalls: [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}
