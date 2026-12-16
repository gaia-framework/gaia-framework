import type { RunExecutionSettings, ResolvedRunExecutionSettings, RunUsageBudget } from '../../../domain/models/runs/RunExecutionSettings.js';
import type { RunContextSettings } from '../../../domain/ports/ai/llm/RunContextAdapter.js';
import { AppError } from '../../../../shared/types/errorTypes.js';

export interface RunExecutionPolicy {
  /** @deprecated Task execution is always checkpointed; retained for configuration compatibility. */
  enabled?: boolean;
  /** @deprecated Task execution is always checkpointed; retained for configuration compatibility. */
  durableByDefault?: boolean;
  maxToolCallRounds?: number | null;
  maxDurationMs?: number | null;
  maximumToolCallRounds?: number;
  maximumDurationMs?: number;
  context?: RunContextSettings;
  budget?: RunUsageBudget;
}

export function resolveRunExecutionSettings(
  requested: RunExecutionSettings | undefined,
  policy: RunExecutionPolicy = {},
  now = Date.now(),
): ResolvedRunExecutionSettings {
  if (requested?.durable === false) reject('Task Runs require checkpointed execution; execution.durable=false is no longer supported.');

  const rounds = resolveLimit(requested?.maxToolCallRounds, policy.maxToolCallRounds, null, policy.maximumToolCallRounds);
  const duration = resolveLimit(requested?.maxDurationMs, policy.maxDurationMs, null, policy.maximumDurationMs);
  const context = resolveContext(requested?.context, policy.context);
  const budget = { ...policy.budget, ...requested?.budget };

  for (const value of Object.values(budget)) {
    if (value != null && (!Number.isSafeInteger(value) || value < 0)) reject('Usage budgets must be nonnegative safe integers or null.');
  }

  const deadline = duration === null ? undefined : now + duration;

  if (deadline !== undefined && !Number.isFinite(new Date(deadline).getTime())) reject('Execution duration is too large.');

  return {
    version: 1,
    durable: true,
    maxToolCallRounds: rounds,
    maxDurationMs: duration,
    ...(deadline === undefined ? {} : { deadlineAt: new Date(deadline).toISOString() }),
    context,
    ...(requested?.context === undefined && policy.context === undefined && { defaultContextBudget: true as const }),
    ...(Object.keys(budget).length ? { budget } : {}),
  };
}

function resolveLimit(
  requested: number | null | undefined,
  configured: number | null | undefined,
  fallback: number | null,
  ceiling?: number,
): number | null {
  const inherited = configured === undefined ? fallback : configured;
  const effective = requested === undefined ? inherited : requested;

  if (effective !== null && (!Number.isSafeInteger(effective) || effective < 1)) reject('Execution limits must be positive safe integers or null.');
  if (ceiling === undefined) return effective;
  if (!Number.isSafeInteger(ceiling) || ceiling < 1) reject('The backend execution ceiling is invalid.');

  if (requested !== undefined && (requested === null || requested > ceiling)) {
    reject('Requested execution limit exceeds backend policy.');
  }

  return effective === null ? ceiling : Math.min(effective, ceiling);
}

function resolveContext(requested?: RunContextSettings, configured?: RunContextSettings): RunContextSettings {
  if (requested?.contextWindowTokens !== undefined) {
    if (configured?.contextWindowTokens === undefined || requested.contextWindowTokens > configured.contextWindowTokens) {
      reject('A context-window override must fit the operator-configured window.');
    }
  }

  const result: RunContextSettings = {
    mode: 'auto',
    triggerRatio: 0.75,
    targetRatio: 0.5,
    ...configured,
    ...requested,
  };

  if (!['auto', 'disabled'].includes(result.mode)) reject('Invalid context-management mode.');
  if (result.unsupportedContent !== undefined && !['pause', 'preserve', 'compact_text'].includes(result.unsupportedContent)) {
    reject('Invalid unsupported-content policy.');
  }
  if (result.contextWindowTokens !== undefined
    && (!Number.isSafeInteger(result.contextWindowTokens) || result.contextWindowTokens < 1)) reject('Invalid context window.');
  if (!(result.targetRatio! > 0 && result.targetRatio! < result.triggerRatio! && result.triggerRatio! < 1)) {
    reject('Context target must be below its trigger, and both must be between zero and one.');
  }

  return result;
}

function reject(message: string): never {
  throw new AppError(422, message, { code: 'run_execution_policy_rejected' });
}
