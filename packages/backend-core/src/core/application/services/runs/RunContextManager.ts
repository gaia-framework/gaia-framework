import { contextCounts } from '../../../../shared/utils/diagnostics/RunOperations.js';
import { defaultOutputReservation } from '../../../domain/services/models/ModelService.js';
import { RunContextCompactionIneligibleError, RunContextManagementError } from '../../../domain/errors/RunContextManagementError.js';
import { RunContextContentUnsupportedError } from '../../../domain/errors/RunContextContentUnsupportedError.js';
import { isOperationCancelledError } from '../../../domain/errors/OperationCancelledError.js';
import { SubagentStateError } from '../../../domain/models/subagents/Subagent.js';
import type { RunContextAdapter, RunContextSettings } from '../../../domain/ports/ai/llm/RunContextAdapter.js';

export interface PreparedRunContext<T> {
  readonly items: T[];
  readonly compacted: boolean;
  readonly inputTokens?: number;
  readonly countingSkipped?: 'unsupported_content' | 'unsupported_provider';
}

// Some catalogs offer almost the whole window as maximum output. If reserving
// it leaves less than one default reply for input, retain the admission estimate.
// Malformed numeric metadata still goes through strict budget validation.
function lacksInputBudget<T>(adapter: RunContextAdapter<T>): boolean {
  const { contextWindowTokens: window, reservedOutputTokens: reserve } = adapter;
  if (window === undefined) return true;
  return Number.isSafeInteger(window) && window > 0 && Number.isSafeInteger(reserve)
    && window - reserve < defaultOutputReservation(window);
}

/** Produces a candidate context. The execution session must persist it before using it. */
export class RunContextManager {
  constructor(private readonly onCompacting?: () => Promise<void>) {}

  async recover<T>(input: readonly T[], settings: RunContextSettings, adapter: RunContextAdapter<T>, signal?: AbortSignal): Promise<PreparedRunContext<T>> {
    if (settings.mode !== 'auto') throw new RunContextManagementError('input_too_large');

    const budget = this.resolveBudget(settings, adapter);
    const count = await this.countInput(input, settings, adapter, signal);
    const target = Math.floor(Math.min(budget.target / 2, count === undefined ? budget.target : count / 2));

    if (count === undefined && settings.unsupportedContent === 'compact_text' && adapter.compactUncountableContent) {
      await this.onCompacting?.();
      const prepared = await this.providerOperation(() => adapter.compactUncountableContent!(input, { ...budget, target, trigger: 0 }, signal), signal);

      if (!prepared.compacted) throw new RunContextManagementError('input_too_large');

      return { ...prepared, countingSkipped: 'unsupported_content' };
    }

    if (count === undefined) throw new RunContextManagementError('input_too_large');

    await this.onCompacting?.();
    const items = await this.providerOperation(() => adapter.compact(input, target, signal, budget.window), signal);
    const after = await this.providerOperation(() => adapter.countTokens(items, signal), signal);

    this.validateCount(after);

    if (after >= count || after > target) throw new RunContextManagementError('input_too_large');

    contextCounts({ lastCompactionBefore: count, lastCompactionAfter: after });
    return { items, compacted: true, inputTokens: after };
  }

  /** Only used after admission has already applied the model service's estimated budget. */
  async prepareDefault<T>(
    input: readonly T[], settings: RunContextSettings, adapter?: RunContextAdapter<T>,
    signal?: AbortSignal, measuredInputTokens?: number,
  ): Promise<PreparedRunContext<T>> {
    signal?.throwIfAborted();

    if (!adapter || (settings.contextWindowTokens === undefined && lacksInputBudget(adapter))) {
      return { items: [...input], compacted: false, countingSkipped: 'unsupported_provider' };
    }

    return this.prepare(input, { unsupportedContent: 'preserve', ...settings }, adapter, signal, measuredInputTokens, true);
  }

  async prepare<T>(
    input: readonly T[],
    settings: RunContextSettings,
    adapter?: RunContextAdapter<T>,
    signal?: AbortSignal,
    measuredInputTokens?: number,
    admissionBudgeted = false,
  ): Promise<PreparedRunContext<T>> {
    signal?.throwIfAborted();

    if (settings.mode === 'disabled') {
      return { items: [...input], compacted: false };
    }

    if (!adapter) {
      throw new RunContextManagementError('unsupported');
    }

    const budget = this.resolveBudget(settings, adapter);
    const inputTokens = measuredInputTokens ?? await this.countInput(input, settings, adapter, signal);

    signal?.throwIfAborted();

    if (inputTokens === undefined) {
      if (settings.unsupportedContent === 'compact_text' && adapter.compactUncountableContent) {
        const partial = await this.providerOperation(() => adapter.compactUncountableContent!(structuredClone(input), budget, signal), signal);

        signal?.throwIfAborted();

        return { ...partial, countingSkipped: 'unsupported_content' };
      }

      return { items: [...input], compacted: false, countingSkipped: 'unsupported_content' };
    }

    this.validateCount(inputTokens);

    contextCounts({
      contextWindow: budget.window, usableInputTokens: budget.usable,
      compactionTriggerTokens: budget.trigger, compactionTargetTokens: budget.target,
      beforePreparationTokens: inputTokens,
    });

    if (inputTokens < budget.trigger) {
      return { items: [...input], compacted: false, inputTokens };
    }

    if (inputTokens > budget.usable) {
      throw new RunContextManagementError('input_too_large');
    }

    return this.compactWithinBudget(input, inputTokens, budget, adapter, admissionBudgeted, signal);
  }

  private async compactWithinBudget<T>(
    input: readonly T[], inputTokens: number, budget: { target: number; trigger: number; window: number },
    adapter: RunContextAdapter<T>, admissionBudgeted: boolean, signal?: AbortSignal,
  ): Promise<PreparedRunContext<T>> {
    let items: T[];
    try {
      await this.onCompacting?.();
      items = await this.providerOperation(() => adapter.compact(structuredClone(input), budget.target, signal, budget.window), signal);
    } catch (error) {
      // Only skip a preflight refusal. Malformed tool batches and provider
      // failures remain fatal, as does a rejection during overflow recovery.
      if (admissionBudgeted && error instanceof RunContextCompactionIneligibleError) {
        return { items: [...input], compacted: false, inputTokens };
      }
      throw error;
    }

    signal?.throwIfAborted();

    if (!Array.isArray(items) || items.length === 0) {
      throw new RunContextManagementError('invalid_compaction');
    }

    const compactedTokens = await this.providerOperation(() => adapter.countTokens(items, signal), signal);

    signal?.throwIfAborted();
    this.validateCount(compactedTokens);

    if (compactedTokens >= inputTokens || compactedTokens >= budget.trigger) {
      throw new RunContextManagementError('invalid_compaction');
    }

    contextCounts({ lastCompactionBefore: inputTokens, lastCompactionAfter: compactedTokens });
    return { items, compacted: true, inputTokens: compactedTokens };
  }

  private async countInput<T>(input: readonly T[], settings: RunContextSettings, adapter: RunContextAdapter<T>, signal?: AbortSignal): Promise<number | undefined> {
    try {
      return await this.providerOperation(() => adapter.countTokens(input, signal), signal);
    } catch (error) {
      signal?.throwIfAborted();

      if (settings.unsupportedContent !== undefined && settings.unsupportedContent !== 'pause' && error instanceof RunContextContentUnsupportedError) {
        return undefined;
      }

      throw error;
    }
  }

  private resolveBudget<T>(settings: RunContextSettings, adapter: RunContextAdapter<T>) {
    const window = settings.contextWindowTokens !== undefined && adapter.contextWindowTokens !== undefined
      ? Math.min(settings.contextWindowTokens, adapter.contextWindowTokens)
      : settings.contextWindowTokens ?? adapter.contextWindowTokens;

    if (window === undefined) {
      throw new RunContextManagementError('unknown_context_window');
    }

    const usable = window - adapter.reservedOutputTokens;
    const triggerRatio = settings.triggerRatio ?? 0.75;
    const targetRatio = settings.targetRatio ?? 0.5;

    if (!Number.isSafeInteger(window) || !Number.isSafeInteger(adapter.reservedOutputTokens)
      || adapter.reservedOutputTokens < 0 || usable <= 0
      || !(targetRatio > 0 && targetRatio < triggerRatio && triggerRatio < 1)) {
      throw new RunContextManagementError('invalid_budget');
    }

    return { window, usable, trigger: Math.floor(usable * triggerRatio), target: Math.floor(usable * targetRatio) };
  }

  private validateCount(count: number): void {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new RunContextManagementError('invalid_budget');
    }
  }

  private async providerOperation<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    try {
      return await work();
    } catch (error) {
      signal?.throwIfAborted();

      if (error instanceof RunContextManagementError || error instanceof SubagentStateError || isOperationCancelledError(error)) {
        throw error;
      }

      // SDK request retries are already bounded; keep their final failure recoverable.
      throw new RunContextManagementError('compaction_failed');
    }
  }
}
