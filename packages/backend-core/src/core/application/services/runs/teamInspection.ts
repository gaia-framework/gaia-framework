import type { AgentTeam, TeamAttempt, TeamNote, TeamTask } from '../../../domain/models/subagents/AgentTeam.js';
import type {
  TeamAssignmentInspection,
  TeamAttemptInspection,
  TeamInspection,
  TeamMessageInspection,
  TeamReviewInspection,
} from '../../dtos/runs/RunInspectionDto.js';
import type { InspectionRecords } from './RunInspectionReader.js';

interface Approval {
  runId: string;
  status: string;
  createdAt: number;
  decidedAt?: number;
}

export interface AdmissionMetadata {
  childRunId: string;
  worker: number;
  role: string;
  dependencyWaitMs?: number;
}

interface TeamContext {
  admissions?: AdmissionMetadata[];
  reviews: Array<TeamReviewInspection & { taskKey: string }>;
  approvals: Approval[];
  allowances: TeamInspection['allowances'];
  partial: boolean;
  startedAt?: number;
  finishedAt?: number;
}

function iso(time?: number) {
  return time != null && Number.isFinite(new Date(time).getTime()) ? new Date(time).toISOString() : undefined;
}

function elapsed(start?: number, end?: number) {
  return start != null && end != null && end >= start ? end - start : undefined;
}

/** Union overlapping approval windows. Several pending tools can share the same human wait. */
function approvalsFor(rows: Approval[]) {
  let end = 0;
  let total: number | undefined;

  for (const row of rows) {
    const start = Math.max(end, row.createdAt);
    const duration = elapsed(start, row.decidedAt);

    if (duration == null || row.decidedAt == null) continue;

    total = (total ?? 0) + duration;
    end = row.decidedAt;
  }

  return { approvalWaitMs: total, pendingApproval: rows.some(row => row.status === 'pending') };
}

function assignment(task: TeamTask, context: TeamContext): TeamAssignmentInspection {
  const history = task.attempts.map(attempt => context.admissions?.find(entry => entry.childRunId === attempt.childRunId));
  const waits = history.flatMap(entry => entry?.dependencyWaitMs == null ? [] : [entry.dependencyWaitMs]);
  const reviews = context.reviews.filter(review => review.taskKey === task.key)
    .map(({ decision, attempt, actor, decidedAt }) => ({ decision, attempt, actor, decidedAt }));
  const firstReview = (attempt: TeamAttempt) => {
    const review = reviews.find(row => row.attempt === attempt.attempt);
    return review ? Date.parse(review.decidedAt) : attempt.decidedAt;
  };

  const attempts = task.attempts.map((attempt, index): TeamAttemptInspection => ({
    attempt: attempt.attempt,
    childRunId: attempt.childRunId,
    worker: history[index]?.worker,
    role: history[index]?.role,
    status: attempt.status,
    admittedAt: iso(attempt.admittedAt),
    completedAt: iso(attempt.completedAt),
    decision: attempt.decision,
    decidedAt: iso(attempt.decidedAt),
    reviewWaitMs: elapsed(attempt.completedAt, firstReview(attempt)),
    revisionRequested: task.attempts[index - 1]?.decision === 'revise',
    ...approvalsFor(context.approvals.filter(row => row.runId === attempt.childRunId)),
  }));

  return {
    key: task.key,
    role: task.role,
    state: task.state,
    dependsOn: task.dependsOn,
    reviews,
    dependencyWaitMs: waits.length ? waits.reduce((sum, value) => sum + value, 0) : elapsed(task.waitingSince, task.readyAt),
    attempts,
  };
}

function delivery(note: TeamNote, recipient?: TeamAttempt): TeamMessageInspection['status'] {
  if (note.deliveredAt) return 'retrieved';
  if (!recipient) return 'unknown';
  if (recipient.completedAt != null || ['completed', 'failed', 'cancelled'].includes(recipient.status)) return 'unretrieved';

  return 'pending';
}

/** Half-open observed intervals. Admission includes queue and approval time, not just compute. */
export function concurrency(intervals: Array<{ admittedAt?: number; completedAt?: number }>) {
  const edges: Array<[number, number]> = [];
  let work = 0;

  for (const { admittedAt, completedAt } of intervals) {
    if (admittedAt == null || completedAt == null || completedAt < admittedAt) return;
    if (completedAt === admittedAt) continue;

    edges.push([admittedAt, 1], [completedAt, -1]);
    work += completedAt - admittedAt;
  }

  if (!edges.length) return;

  edges.sort(([a, left], [b, right]) => a - b || left - right);
  let peak = 0;
  let active = 0;

  for (const [, delta] of edges) {
    active += delta;
    peak = Math.max(peak, active);
  }

  return { peak, average: work / (edges.at(-1)![0] - edges[0][0]) };
}

export function inspectTeam(board: AgentTeam, records: InspectionRecords, context: TeamContext): TeamInspection {
  // The dispatcher may not have reconciled the board yet. The owned child Run is authoritative.
  const children = new Map(records.descendants?.map(node => [node.id, node]));
  const tasks = board.tasks.map(task => ({
    ...task,
    attempts: task.attempts.map(attempt => {
      const child = children.get(attempt.childRunId);
      if (child?.parentRunId !== board.rootRunId) return attempt;
      return { ...attempt, status: child.status, completedAt: child.completedAt?.getTime() ?? attempt.completedAt };
    }),
  }));
  const attempts = tasks.flatMap(task => task.attempts);
  const byRun = new Map(attempts.map(attempt => [attempt.childRunId, attempt]));
  const closed = !['active', 'sealed'].includes(board.status);

  return {
    status: board.status,
    tasks: board.tasks.length,
    accepted: board.tasks.filter(task => task.state === 'accepted').length,
    attempts: attempts.length,
    startedAt: iso(context.startedAt),
    finishedAt: iso(context.finishedAt),
    allowances: context.allowances,
    partial: !!(records.partialTree || records.truncated || context.partial)
      || byRun.size !== attempts.length || attempts.some(item => children.get(item.childRunId)?.parentRunId !== board.rootRunId),
    peakConcurrentAttempts: concurrency(attempts)?.peak,
    assignments: tasks.map(task => assignment(task, context)),
    messages: board.notes.map(note => ({
      senderRunId: note.senderRunId,
      recipientRunId: note.recipientRunId,
      queuedAt: note.createdAt,
      retrievedAt: note.deliveredAt,
      status: closed && !note.deliveredAt ? 'unretrieved' : delivery(note, byRun.get(note.recipientRunId)),
    })),
  };
}
