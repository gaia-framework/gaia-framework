import type { Run } from '../../../models/runs/Run.js';

/** Server-derived trace identity only. Never carries prompts, credentials or baggage. */
export interface RunTraceIdentity {
  traceId: string;
  spanId: string;
  traceFlags: number;
}

export type RunStage = 'admission' | 'prepare' | 'approval' | 'context' | 'context_recovery';

export interface RunApprovalObservation {
  runId: string;
  traceContext?: RunTraceIdentity;
  decision: 'approved' | 'rejected';
  gatedCalls: number;
  waitMs?: number;
}

export interface RunTraceContext {
  stage?<T>(stage: RunStage, work: () => Promise<T>, input?: { runId: string; traceContext?: RunTraceIdentity }): Promise<T>;
  observeSkippedAttempt?(runId: string, reason: 'already_terminal' | 'lease_lost'): void;
  observeRun?(run: Pick<Run, 'id' | 'status' | 'statusDetail'>): void;
  observeApproval?(input: RunApprovalObservation): void;
  observeContext?(input: {
    compacted: boolean;
    inputTokens?: number;
    countingSkipped?: string;
  }): void;
  capture(): RunTraceIdentity | undefined;
}
