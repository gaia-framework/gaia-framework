import type { ConfigService } from '@gaia-framework/config';
import type { StartRunInput } from '../../../domain/services/runs/RunEngine.js';
import type { SubagentBudgetLimits } from '../../../domain/ports/repositories/subagents/SubagentRepository.js';

const fields = {
  maxRequests: 'maxModelRequests',
  maxAdmissions: 'maxAdmissions',
  maxReservedInputTokens: 'maxReservedInputTokens',
  maxReservedOutputTokens: 'maxReservedOutputTokens',
  maxReservedCostMicroUnits: 'maxReservedCostMicroUnits',
} as const;

/** Captured task choices apply before root creation; persisted roots remain authoritative. */
export function resolveSubagentBudgetLimits(config: ConfigService, execution: StartRunInput['execution']): SubagentBudgetLimits {
  const result: SubagentBudgetLimits = {};

  for (const [field, configuration] of Object.entries(fields) as Array<[keyof typeof fields, string]>) {
    result[field] = execution?.budget?.[field] !== undefined ? execution.budget[field]
      : config.getOptional<number | null>(`runs.subagents.${configuration}`) ?? null;
  }

  if (execution?.budget?.deadlineAt !== undefined) result.deadlineAt = execution.budget.deadlineAt;

  return result;
}
