import type { RunApprovalJsonValue } from '../../../domain/models/runs/RunApproval.js';
import type { RunContextAdapter, RunContextSettings } from '../../../domain/ports/ai/llm/RunContextAdapter.js';
import { isOperationCancelledError } from '../../../domain/errors/OperationCancelledError.js';
import { RunContextManagementError } from '../../../domain/errors/RunContextManagementError.js';
import { RunRecoveryRequiredError } from '../../../domain/errors/RunRecoveryRequiredError.js';
import { SubagentStateError } from '../../../domain/models/subagents/Subagent.js';
import { SubagentBudgetAdmissionSuspended } from '../../../domain/errors/SubagentBudgetAdmissionSuspended.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { retainedRunToolResultPreview, type RetainedRunToolResult } from '../../../domain/services/runs/RunToolResultContext.js';

const FALLBACK_BATCH_CHARACTERS = 32_768;

/** Projects persisted results into one complete request without changing canonical output. */
export class RunToolResultBudget {
  async prepare<T>(
    input: readonly T[], results: readonly RetainedRunToolResult[], settings: RunContextSettings,
    adapter?: RunContextAdapter<T>, signal?: AbortSignal,
  ): Promise<{ items: T[]; inputTokens?: number }> {
    signal?.throwIfAborted();

    if (!results.length || !adapter?.toolResults) return { items: [...input] };

    const projection = adapter.toolResults(input, results);
    if (!projection.results.length) return { items: [...input] };

    const outputs = new Map(projection.results.map(result => [result.reference.providerCallId, result.value]));
    const limit = resolveInputLimit(settings, adapter);
    const fallback = () => projection.apply(fallbackOutputs(projection.results));

    if (limit === undefined) return { items: fallback() };

    const countInput = async (items = projection.apply(outputs)) => {
      signal?.throwIfAborted();
      const count = await adapter.countTokens(items, signal);
      signal?.throwIfAborted();

      if (!Number.isSafeInteger(count) || count < 0) throw new RunContextManagementError('invalid_budget');

      return count;
    };
    const fits = async () => await countInput() < limit;

    try {
      const items = projection.apply(outputs);
      const inputTokens = await countInput(items);
      if (inputTokens < limit) return { items, inputTokens };

      // Explicit page reads must remain readable, not turn into references to references.
      const candidates = projection.results.filter(result => result.toolName !== 'run_tool_result_read');
      for (const result of candidates) outputs.set(result.reference.providerCallId, preview(result, 0));

      // A reference can cost more than its complete output. Reduce that baseline
      // using the provider's full-request count even while it exceeds the limit.
      let baseline = await countInput();
      for (const result of candidates) {
        const id = result.reference.providerCallId;
        const previous = outputs.get(id)!;
        outputs.set(id, result.value);
        const expanded = await countInput();

        if (expanded <= baseline) baseline = expanded;
        else outputs.set(id, previous);
      }

      // If history plus minimal references cannot fit, normal context management must
      // compact it or pause safely. Never discard instructions or unmatched messages.
      if (baseline >= limit) return { items: projection.apply(outputs) };

      // Smaller complete results first; call order breaks ties deterministically.
      const ordered = [...candidates].sort((a, b) => JSON.stringify(a.value).length - JSON.stringify(b.value).length);
      for (const result of ordered) {
        const id = result.reference.providerCallId;
        if (outputs.get(id) === result.value) continue;

        outputs.set(id, result.value);
        if (await fits()) continue;

        outputs.set(id, preview(result, 4096));
        if (!await fits()) outputs.set(id, preview(result, 0));
      }

      return { items: projection.apply(outputs) };
    } catch (error) {
      signal?.throwIfAborted();
      if (mustPropagate(error)) throw error;

      return { items: fallback() };
    }
  }
}

function resolveInputLimit<T>(settings: RunContextSettings, adapter: RunContextAdapter<T>): number | undefined {
  const windows = [settings.contextWindowTokens, adapter.contextWindowTokens].filter(value => value !== undefined);
  const reserve = adapter.reservedOutputTokens;
  const ratio = settings.triggerRatio ?? 0.75;

  if (!windows.length || windows.some(value => !Number.isSafeInteger(value) || value <= 0)
    || !Number.isSafeInteger(reserve) || reserve < 0 || !(ratio > 0 && ratio < 1)) return undefined;

  const usable = Math.min(...windows) - reserve;

  return usable > 0 ? Math.floor(usable * ratio) : undefined;
}

function preview(result: RetainedRunToolResult, characters: number): RunApprovalJsonValue {
  return retainedRunToolResultPreview(result.value, result.reference, characters);
}

function fallbackOutputs(results: readonly RetainedRunToolResult[]): Map<string, RunApprovalJsonValue> {
  const outputs = new Map(results.map(result => [result.reference.providerCallId,
    result.toolName === 'run_tool_result_read' ? result.value : preview(result, 0)]));
  let remaining = FALLBACK_BATCH_CHARACTERS - JSON.stringify([...outputs.values()]).length;

  for (const result of results) {
    if (result.toolName === 'run_tool_result_read') continue;

    const id = result.reference.providerCallId;
    const minimalSize = JSON.stringify(outputs.get(id)).length;
    const fullSize = JSON.stringify(result.value).length;
    const candidate = fullSize <= minimalSize || fullSize - minimalSize <= remaining
      ? result.value : preview(result, 4096);
    const delta = JSON.stringify(candidate).length - minimalSize;

    if (delta <= 0 || delta <= remaining) {
      outputs.set(id, candidate);
      remaining -= delta;
    }
  }

  return outputs;
}

function mustPropagate(error: unknown): boolean {
  if (isOperationCancelledError(error) || error instanceof RunRecoveryRequiredError
    || error instanceof SubagentStateError || error instanceof SubagentBudgetAdmissionSuspended
    || error instanceof AppError) return true;

  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;

  return status === 401 || status === 403;
}
