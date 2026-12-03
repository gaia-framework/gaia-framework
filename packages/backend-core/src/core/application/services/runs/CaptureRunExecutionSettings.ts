import type { ConfigService } from '@gaia-framework/config';
import type { ResolvedRunExecutionSettings, RunExecutionSettings } from '../../../domain/models/runs/RunExecutionSettings.js';
import { AppError } from "../../../../shared/types/errorTypes.js";
import { resolveRunExecutionSettings, type RunExecutionPolicy } from './ResolveRunExecutionSettings.js';

/** Capture policy once at admission, before persistent messages or Run state exist. */
export function captureRunExecutionSettings(
  requested: RunExecutionSettings | undefined,
  config: ConfigService | undefined,
  now: number = Date.now(),
): ResolvedRunExecutionSettings {
  const policy = config?.getOptional<RunExecutionPolicy>('ai.llm.options.execution') ?? {};
  const sharedDuration = config?.getOptional<number | null>('runs.subagents.maxTaskDurationMs') ?? null;

  if (sharedDuration != null && (!Number.isSafeInteger(sharedDuration) || sharedDuration < 1))
    throw new AppError(422, 'The configured task duration is invalid.', { code: 'run_execution_policy_rejected' });

  const legacyDuration = config?.getOptionalNumber('queues.registry.runs.execution.maxDurationMs');
  const maximumDurationMs = legacyDuration && legacyDuration > 0
    ? Math.min(policy.maximumDurationMs ?? legacyDuration, legacyDuration)
    : policy.maximumDurationMs;

  const resolved = resolveRunExecutionSettings(
    requested,
    {
      ...policy,
      // The shipped unified default is null. It must not erase an explicitly
      // configured legacy task duration; request overrides still resolve below.
      maxDurationMs: policy.maxDurationMs ?? sharedDuration,
      maximumDurationMs,
      budget: {
        maxRequests: config?.getOptional<number | null>('runs.subagents.maxModelRequests') ?? null,
        maxAdmissions: config?.getOptional<number | null>('runs.subagents.maxAdmissions') ?? null,
        maxReservedInputTokens: config?.getOptional<number | null>('runs.subagents.maxReservedInputTokens') ?? null,
        maxReservedOutputTokens: config?.getOptional<number | null>('runs.subagents.maxReservedOutputTokens') ?? null,
        maxReservedCostMicroUnits: config?.getOptional<number | null>('runs.subagents.maxReservedCostMicroUnits') ?? null,
        ...policy.budget,
      },
    },
    now,
  );
  // New Runs have one absolute deadline in execution settings. The legacy
  // delegation ledger deadline remains only for already-persisted roots.
  resolved.budget = { ...resolved.budget, deadlineAt: null };

  if (resolved?.durable) {
    const key = config?.getOptionalString('toolApprovals.providerContinuationEncryptionKey');

    if (!key || !/^[a-fA-F0-9]{64}$/.test(key)) {
      throw new AppError(503, 'Durable execution encryption is not configured.', { code: 'run_continuation_encryption_unavailable' });
    }
  }

  return resolved;
}
