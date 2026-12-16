import type { RunContextSettings } from '../../ports/ai/llm/RunContextAdapter.js';

export interface RunUsageBudget {
  maxRequests?: number | null;
  maxAdmissions?: number | null;
  maxReservedInputTokens?: number | null;
  maxReservedOutputTokens?: number | null;
  maxReservedCostMicroUnits?: number | null;
}

export interface RunExecutionSettings {
  /** @deprecated New task Runs are always checkpointed. true is accepted for older clients; false is rejected. */
  durable?: boolean;
  /** null explicitly disables the round limit; omission inherits backend policy. */
  maxToolCallRounds?: number | null;
  /** null explicitly disables the duration limit; omission inherits backend policy. */
  maxDurationMs?: number | null;
  context?: RunContextSettings;
  /** Shared cumulative limits; null is unlimited. Usage is reconciled after physical calls. */
  budget?: RunUsageBudget;
}

export interface ResolvedRunExecutionSettings extends RunExecutionSettings {
  /** Admission format version. Absent on existing persisted execution settings; never inferred during recovery. */
  version?: 1;
  durable: boolean;
  maxToolCallRounds: number | null;
  /** Absolute deadline survives worker restarts and approval waits. */
  deadlineAt?: string;
  /** Admission applies local token budgeting to new automatic Runs. Older snapshots may lack this guard. */
  defaultContextBudget?: true;
  budget?: RunUsageBudget & { /** Captured absolute shared deadline; never restarted on recovery. */ deadlineAt?: number | null };
}

export interface RunExecutionAuthority {
  runId: string;
  ownerId: string;
}
