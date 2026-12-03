import { SubagentStateError } from '../models/subagents/Subagent.js';

type BudgetCode = 'budget_exhausted' | 'budget_capacity_unknown' | 'budget_pricing_unknown';

/** Only raised when assignment admission rolled back, before any external effect. */
export class SubagentBudgetAdmissionSuspended extends SubagentStateError {
  constructor(code: BudgetCode) {
    super(code);
    this.name = 'SubagentBudgetAdmissionSuspended';
  }
}

export function isSubagentBudgetStateError(error: unknown): error is SubagentStateError & { code: BudgetCode } {
  return error instanceof SubagentStateError
    && ['budget_exhausted', 'budget_capacity_unknown', 'budget_pricing_unknown'].includes(error.code);
}
