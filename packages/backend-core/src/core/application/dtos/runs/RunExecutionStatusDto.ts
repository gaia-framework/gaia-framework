import type { ResolvedRunExecutionSettings } from '../../../domain/models/runs/RunExecutionSettings.js';
import type { SubagentExecutionBudget } from '../../../domain/ports/repositories/subagents/SubagentRepository.js';

export interface RunExecutionStatusDto {
  runId: string;
  settings?: ResolvedRunExecutionSettings;
  consumedToolRounds: number;
  compactions: number;
  contextCountingSkips: number;
  recoveryRequired: boolean;
  budgetRequired: boolean;
  policyRevision: number;
  sharedBudget?: SubagentExecutionBudget;
  uncertainToolCallIds: string[];
}
