import type { RunStatus, RunStatusDetail } from '../../../domain/models/runs/Run.js';

export interface RunVersions {
  instructions?: string;
  tools?: string;
  settings?: string;
  agent?: string;
  release?: string;
}

export interface ConversationTurn {
  runId: string;
  status: string;
  createdAt: string;
  completedAt?: string;
  model?: string;
  historyMessages?: number;
  inputContextTokens?: number;
  toolCalls: number;
  childRuns: number;
  usage: RunInspection['usage'];
  versions?: RunVersions;
}

/** Newest first. Totals cover this page, including each owned descendant exactly once. */
export interface ConversationInspection {
  conversationId: string;
  turns: ConversationTurn[];
  usage: RunInspection['usage'];
  childUsage: RunInspection['usage'];
  models: Array<{ model?: string; usage: RunInspection['usage'] }>;
  toolCalls: number;
  childRuns: number;
  modelSwitches: number;
  partial: boolean;
  nextBefore?: string;
}

export interface RunOperation {
  kind: string;
  at: string;
  status: string;
  name?: string;
  provider?: string;
  model?: string;
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  reason?: string;
  httpStatus?: number;
  waitMs?: number;
  retries?: number;
}

export interface RunFeedback {
  rating: 'positive' | 'negative';
  reason?: 'incorrect' | 'wrong_tool' | 'incomplete' | 'slow' | 'instructions' | 'other';
}

export interface RunDiagnostics {
  operations: RunOperation[];
  context?: Record<string, number>;
  warnings: string[];
  truncated: boolean;
}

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
  versions?: RunVersions;
  diagnostics?: RunDiagnostics;
  feedback?: RunFeedback;
  feedbackEnabled?: boolean;
  tree?: {
    nodes: Array<{
      runId: string;
      parentRunId?: string;
      model?: string;
      status: string;
      createdAt: string;
      completedAt?: string;
      usage: RunInspection['usage'];
    }>;
    partial: boolean;
    usage: RunInspection['usage'];
  };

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
