import type { RunStatus, RunStatusDetail } from '../../../domain/models/runs/Run.js';

export interface RunVersions {
  instructions?: string;
  tools?: string;
  settings?: string;
  agent?: string;
  release?: string;
}

interface UsageTotals extends RunInspectionUsage {
  reservations: number;
  missingTokenReports: number;
  unpriced: number;
}

interface RunOverview {
  runId: string;
  status: RunStatus;
  createdAt: string;
  completedAt?: string;
  model?: string;
  versions?: RunVersions;
  usage: UsageTotals;
}

interface ConversationCounts {
  toolCalls: number;
  childRuns: number;
}

export interface ConversationTurn extends RunOverview, ConversationCounts {
  team?: TeamTurnSummary;
  historyMessages?: number;
  inputContextTokens?: number;
}

/** Newest first. Totals cover this page, including each owned descendant exactly once. */
export interface ConversationInspection extends ConversationCounts {
  conversationId: string;
  turns: ConversationTurn[];
  usage: UsageTotals;
  childUsage: UsageTotals;
  models: Array<{ model?: string; usage: UsageTotals }>;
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

export interface TeamTurnSummary {
  status: string;
  tasks: number;
  accepted: number;
  attempts: number;
}

export interface TeamAttemptInspection {
  attempt: number;
  childRunId: string;
  worker?: number;
  role?: string;
  status: string;
  admittedAt?: string;
  completedAt?: string;
  decision?: string;
  decidedAt?: string;
  reviewWaitMs?: number;
  approvalWaitMs?: number;
  pendingApproval?: boolean;
  revisionRequested: boolean;
}

export interface TeamReviewInspection {
  decision: string;
  actor: string;
  attempt?: number;
  decidedAt: string;
}

export interface TeamAssignmentInspection {
  key: string;
  role: string;
  state: string;
  dependsOn: string[];
  dependencyWaitMs?: number;
  reviews?: TeamReviewInspection[];
  attempts: TeamAttemptInspection[];
}

export interface TeamMessageInspection {
  senderRunId: string;
  recipientRunId: string;
  queuedAt: string;
  retrievedAt?: string;
  status: 'pending' | 'retrieved' | 'unretrieved' | 'unknown';
}

export interface TeamInspection extends TeamTurnSummary {
  partial: boolean;
  startedAt?: string;
  finishedAt?: string;
  peakConcurrentAttempts?: number;
  allowances: Array<{
    resource: string;
    limit: number;
    used: number;
    remaining: number;
  }>;
  assignments: TeamAssignmentInspection[];
  messages: TeamMessageInspection[];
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
export interface RunInspection extends RunOverview {
  team?: TeamInspection;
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
      usage: UsageTotals;
    }>;
    partial: boolean;
    usage: UsageTotals;
  };

  statusDetail?: RunStatusDetail;
  origin?: string;
  admissionTraceId?: string;
  context: {
    historyMessages?: number;
    availableTools?: number;
    scope?: 'default' | 'project-only';
    memoryClaims?: number;
    compactions?: number;
    contextCountingSkips?: number;
  };
  timeline: RunInspectionEvent[];
  gaps: Array<'snapshot_unavailable' | 'events_unavailable' | 'records_limited'>;
}
