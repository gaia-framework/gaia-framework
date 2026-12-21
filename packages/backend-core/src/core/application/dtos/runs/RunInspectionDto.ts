import type { RunStatus, RunStatusDetail } from '../../../domain/models/runs/Run.js';

export interface RunInspectionUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  reasoningOutputTokens?: number;
  reportedCostMicroUnits?: number;
  estimatedCostMicroUnits?: number;
}

export type RunInspectionEvent = { at: string } & (
  | { kind: 'state'; state: string }
  | { kind: 'reservation'; usage: RunInspectionUsage; reservedCostMicroUnits?: number }
  | { kind: 'tool'; name: string; status: string }
  | { kind: 'approval'; status: string; decidedAt?: string }
  | { kind: 'subagent'; runId: string; status: RunStatus; completedAt?: string }
);

/** Metadata from retained records for a single Run. Child usage is never rolled into parent totals. */
export interface RunInspection {
  runId: string;
  status: RunStatus;
  statusDetail?: RunStatusDetail;
  origin?: string;
  createdAt: string;
  completedAt?: string;
  model?: string;
  admissionTraceId?: string;
  context: {
    historyMessages?: number;
    availableTools?: number;
    scope?: 'default' | 'project-only';
    memoryClaims?: number;
    compactions?: number;
    contextCountingSkips?: number;
  };
  usage: RunInspectionUsage & {
    reservations: number;
    missingTokenReports: number;
    unpriced: number;
  };
  timeline: RunInspectionEvent[];
  gaps: Array<'snapshot_unavailable' | 'events_unavailable' | 'records_limited'>;
}
