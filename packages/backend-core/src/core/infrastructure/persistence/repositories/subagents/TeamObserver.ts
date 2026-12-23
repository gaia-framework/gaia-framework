import type { Knex } from 'knex';
import type { AgentTeam } from '../../../../domain/models/subagents/AgentTeam.js';
import type { RunTraceIdentity } from '../../../../domain/ports/services/runs/RunTraceContext.js';
import type { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import { recordTelemetry } from '../../../../domain/ports/metrics/recordTelemetry.js';
import { concurrency, type AdmissionMetadata } from '../../../../application/services/runs/teamInspection.js';
import { activeTeamTrace, traceTeamTransition } from '../../../services/telemetry/teamTrace.js';
import { observeTeamUsage } from './teamUsage.js';

type Change = { actor: string; kind: string; taskKey?: string };
type Identity = { userId: string; rootRunId: string };

interface TaskClock {
  state: string;
  since?: number;
  admission?: RunTraceIdentity;
}

interface Observation {
  startedAt?: number;
  readyToFinishAt?: number;
  sealedAt?: number;
  finishedAt?: number;
  plan?: RunTraceIdentity;
  admissions: AdmissionMetadata[];
  tasks: number;
  accepted: number;
  attempts: number;
  clocks: TaskClock[];
}

/** Private storage metadata. Kept off the domain board, command receipts and every tool response. */
export function decodeBoard(data: string, observer?: TeamObserver): AgentTeam {
  const board: AgentTeam & { observation?: Observation } = JSON.parse(data);
  if (observer) observer.previous = board.observation;
  delete board.observation;
  return board;
}

function interval(metrics: MetricsService, phase: string, start?: number, end?: number) {
  if (start != null && end != null && end >= start)
    metrics.recordHistogram('gaia.agent_teams.phase.duration', (end - start) / 1000, { phase });
}

// Tasks retain their order on edit. New tasks are appended and retries keep the same slot.
function clocks(board: AgentTeam, previous: Observation | undefined, event: Change, time: number) {
  return board.tasks.map((task, index): TaskClock => {
    const old = previous?.clocks[index];
    if (old?.state === task.state && task.state !== 'ready') return old;

    let since: number | undefined;
    if (old || event.kind === 'plan' || event.kind === 'edit') since = time;
    if (task.state === 'ready') since = task.readyAt;
    if (task.state === 'review') since = task.attempts.at(-1)?.completedAt;

    return {
      state: task.state,
      since,
      admission: task.state === 'assigned' ? activeTeamTrace() : old?.admission,
    };
  });
}

function admissionHistory(board: AgentTeam, previous: Observation | undefined, event: Change) {
  const history = previous?.admissions ?? [];
  if (event.kind !== 'assigned') return history;

  const task = board.tasks.find(row => row.key === event.taskKey);
  const attempt = task?.attempts.at(-1);
  if (!attempt || !task) return history;

  const sameWorker = new Set(board.tasks.flatMap(row => row.attempts)
    .filter(row => row.subagentId === attempt.subagentId).map(row => row.childRunId));
  const prior = history.find(row => sameWorker.has(row.childRunId));
  const worker = prior?.worker ?? 1 + Math.max(0, ...history.map(row => row.worker));
  const dependencyWaitMs = task.waitingSince != null && task.readyAt != null && task.readyAt >= task.waitingSince
    ? task.readyAt - task.waitingSince : undefined;

  return [...history, { childRunId: attempt.childRunId, worker, role: task.role, dependencyWaitMs }];
}

function progress(board: AgentTeam, event: Change, previous: Observation | undefined, now: number): Observation {
  const resolved = board.tasks.length > 0 && board.tasks.every(task =>
    task.state === 'accepted' || task.state === 'abandoned');
  const readyToFinishAt = resolved ? previous?.readyToFinishAt ?? now : undefined;

  return {
    readyToFinishAt,
    startedAt: event.kind === 'plan' ? now : previous?.startedAt,
    plan: event.kind === 'plan' ? activeTeamTrace() : previous?.plan,
    sealedAt: event.kind === 'sealed' ? now : previous?.sealedAt,
    finishedAt: ['active', 'sealed'].includes(board.status) ? undefined : now,
    admissions: admissionHistory(board, previous, event),
    tasks: board.tasks.length,
    accepted: board.tasks.filter(task => task.state === 'accepted').length,
    attempts: board.tasks.reduce((total, task) => total + task.attempts.length, 0),
    clocks: clocks(board, previous, event, now),
  };
}

function closing(board: AgentTeam) {
  const revisions = new Set<string>();
  const attempts = board.tasks.flatMap(task => {
    task.attempts.forEach((attempt, index) => {
      if (task.attempts[index - 1]?.decision === 'revise') revisions.add(attempt.childRunId);
    });
    return task.attempts;
  });

  return { revisions, overlap: concurrency(attempts) };
}

/** One observer per locked mutation. Capture scalar values before further changes in this transaction. */
export class TeamObserver {
  previous?: Observation;

  constructor(
    private readonly db: Knex,
    private readonly metrics?: MetricsService,
    private readonly recovery = false,
  ) {}

  messages(trx: Knex.Transaction, kind: 'send' | 'inbox', delays: number[]) {
    const metrics = this.metrics;
    if (!metrics) return;

    void trx.executionPromise.then(() => recordTelemetry(() => {
      if (kind === 'send') {
        metrics.incrementCounter('gaia.agent_teams.messages', 1, { outcome: 'queued' });
      } else if (!delays.length) {
        metrics.incrementCounter('gaia.agent_teams.empty_inboxes', 1);
      } else {
        metrics.incrementCounter('gaia.agent_teams.messages', delays.length, { outcome: 'retrieved' });
        for (const delay of delays) {
          if (Number.isFinite(delay) && delay >= 0) interval(metrics, 'retrieval', 0, delay);
        }
      }
    }), () => { /* Rolled back. */ });
  }

  transition(trx: Knex.Transaction, identity: Identity, board: AgentTeam, event: Change, now: number) {
    const previous = this.previous;
    const next = progress(board, event, previous, now);
    this.previous = next;

    if (this.metrics && this.metrics.isEnabled?.() !== false) {
      this.schedule(trx, identity, board, event, now, previous, next, this.metrics);
    }

    return next;
  }

  private schedule(
    trx: Knex.Transaction, identity: Identity, board: AgentTeam, event: Change, now: number,
    previous: Observation | undefined, next: Observation, metrics: MetricsService,
  ) {
    const index = board.tasks.findIndex(task => task.key === event.taskKey);
    const latest = board.tasks[index]?.attempts.at(-1);
    const ready = next.clocks.filter((clock, i) => clock.state === 'ready'
      && previous?.clocks[i]?.state === 'waiting' && board.tasks[i].dependsOn.length > 0).length;
    const transition = {
      rootRunId: board.rootRunId, actor: event.actor, kind: event.kind, revision: board.revision,
      attempt: latest?.attempt, childRunId: latest?.childRunId,
      handoffs: event.kind === 'assigned' ? latest?.inputs.length ?? 0 : 0,
      ready, recovered: this.recovery, plan: next.plan, admission: next.clocks[index]?.admission,
    };
    const terminal = next.finishedAt == null ? undefined : closing(board);
    const recipients = new Set<string>();
    if (event.actor === 'system' && latest) recipients.add(latest.childRunId);
    if (terminal) {
      previous?.clocks.forEach((clock, i) => {
        const active = board.tasks[i]?.attempts.at(-1);
        if (clock.state === 'assigned' && active) recipients.add(active.childRunId);
      });
    }
    const unread = board.notes.filter(note => recipients.has(note.recipientRunId) && !note.deliveredAt).length;
    const outcome = board.status;

    void trx.executionPromise.then(() => {
      recordTelemetry(() => traceTeamTransition(transition));
      recordTelemetry(() => {
        if (unread) metrics.incrementCounter('gaia.agent_teams.messages', unread, { outcome: 'unretrieved' });
        previous?.clocks.forEach((clock, i) => {
          if (clock.state === 'blocked' && next.clocks[i].state !== 'blocked')
            interval(metrics, 'blocked', clock.since, now);
        });
      });
      if (terminal) this.completed(metrics, identity, terminal, next, outcome);
    }, () => { /* A rollback never records a committed transition. */ });
  }

  private completed(
    metrics: MetricsService, identity: Identity, terminal: ReturnType<typeof closing>, timing: Observation, outcome: string,
  ) {
    recordTelemetry(() => {
      metrics.incrementCounter('gaia.agent_teams.completed', 1, { outcome });
      interval(metrics, 'team', timing.startedAt, timing.finishedAt);
      interval(metrics, 'finalization', timing.readyToFinishAt ?? timing.sealedAt, timing.finishedAt);
      if (terminal.overlap)
        metrics.recordHistogram('gaia.agent_teams.parallelism', terminal.overlap.average);
    });

    // Read once after commit, outside the lock and outside request execution.
    setImmediate(() => {
      void observeTeamUsage(this.db, metrics, identity.userId, identity.rootRunId, terminal.revisions)
        .catch(() => recordTelemetry(() => metrics.incrementCounter('gaia.agent_teams.usage_omitted', 1, { reason: 'unavailable' })));
    });
  }
}
