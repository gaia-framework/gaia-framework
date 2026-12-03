import type { SubagentDispatchLease } from '../../../domain/ports/repositories/subagents/SubagentRepository.js';
import type { StartRunInput } from '../../../domain/services/runs/RunEngine.js';

/** The existing Runs application prepares eligible work without a second execution engine. */
export interface SubagentRunAdmission {
  prepare(lease: SubagentDispatchLease): Promise<StartRunInput>;
  dispatch(input: StartRunInput): Promise<void>;
  cancel(runId: string, userId: string): Promise<void>;
  reject(runId: string, error: unknown): Promise<void>;
}
