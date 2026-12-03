import type { SubagentProgressLimits, SubagentReport } from '../../../models/subagents/SubagentProgress.js';

export interface SubagentProgressRepository {
  append(userId: string, childRunId: string, invocationId: string, message: string,
    limits: SubagentProgressLimits, now: Date): Promise<SubagentReport>;
  list(userId: string, subagentId: string, limit: number): Promise<SubagentReport[]>;
  hasPending(userId: string, parentRunId: string, childRunIds: readonly string[]): Promise<boolean>;
  /** Stable receipt: retrying this provider call returns the same bounded batch. */
  take(userId: string, parentRunId: string, childRunIds: readonly string[], receiptId: string): Promise<SubagentReport[]>;
  listUnpublished(limit: number): Promise<Array<{ userId: string; report: SubagentReport }>>;
  markPublished(reportId: string): Promise<void>;
}
