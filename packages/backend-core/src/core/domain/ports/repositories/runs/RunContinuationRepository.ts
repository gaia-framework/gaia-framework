import type { RunContinuationState } from '../../../models/runs/RunContinuationState.js';
import type { RunExecutionAuthority } from '../../../models/runs/RunExecutionSettings.js';

export interface RunContinuationRepository {
  get(runId: string): Promise<RunContinuationState | null>;
  /** Advance only the revision of an unchanged prepared request under its current execution fence. */
  confirmUnchanged?(authority: RunExecutionAuthority, revision: number): Promise<void>;
  save(state: RunContinuationState, authority: RunExecutionAuthority, references?: unknown): Promise<RunContinuationState>;
}
