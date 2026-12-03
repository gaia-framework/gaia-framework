import type { ResolvedRunExecutionSettings } from '../../../models/runs/RunExecutionSettings.js';

export interface RunExecutionPolicyExtension {
  idempotencyKey: string;
  expectedRevision: number;
  limits: { maxToolCallRounds?: number | null; deadlineAt?: string | null };
}

export interface RunExecutionPolicyRevision {
  revision: number;
  settings: ResolvedRunExecutionSettings;
}

/** Owner-authorized policy changes while execution is safely parked. */
export interface RunExecutionPolicyRepository {
  getRevision(runId: string, userId: string): Promise<number>;
  extend(runId: string, userId: string, extension: RunExecutionPolicyExtension): Promise<RunExecutionPolicyRevision>;
}

export class RunExecutionPolicyConflict extends Error {
  constructor(readonly code: 'not_found' | 'not_paused' | 'execution_busy' | 'revision_conflict' | 'idempotency_conflict' | 'invalid_extension') {
    super(code);
  }
}
