import type { Knex } from 'knex';
import type { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import { field } from '../runs/inspectionFields.js';

const states = ['waiting', 'ready', 'assigned', 'review', 'blocked', 'finalizing', 'ready_unpaused', 'queued_unpaused'] as const;
type State = typeof states[number];
type Clock = { state: State; since?: number };

interface Progress {
  clocks: Clock[];
  readyToFinishAt?: number;
  sealedAt?: number;
}

class TeamHealth {
  private readonly counts = new Map<State, number>();
  private readonly ages = new Map<State, number>();
  private readonly unknown = new Set<State>();
  private readonly workers = { running: 0, queued: 0, waiting: 0, cancelling: 0 };
  private boards = 0;
  private missing = 0;

  constructor(private readonly now: number) {}

  private observe(state: State, since?: number) {
    this.counts.set(state, (this.counts.get(state) ?? 0) + 1);

    if (since == null || !Number.isFinite(since) || since > this.now) {
      this.unknown.add(state);
      return;
    }

    this.ages.set(state, Math.max(this.ages.get(state) ?? 0, (this.now - since) / 1000));
  }

  add(status: string, detail: string | null, progress: Progress | undefined, children: Array<{ state: string; createdAt: number }>) {
    this.boards++;

    const paused = (state: string | null) =>
      state === 'cancelling' || (state?.startsWith('waiting_for_') && state !== 'waiting_for_subagents');
    const held = paused(detail) || children.some(child => paused(child.state));

    for (const { state: child, createdAt } of children) {
      if (child === 'running' || child === 'cancelling') {
        this.workers[child]++;
      } else if (child.startsWith('waiting_for_')) {
        this.workers.waiting++;
      } else if (child === 'queued' || child.startsWith('queued_')) {
        this.workers.queued++;
        if (!held) this.observe('queued_unpaused', createdAt);
      }
    }

    if (!progress) {
      this.missing++;
      return;
    }

    if (status === 'sealed' || progress.readyToFinishAt != null) {
      if (!held) this.observe('finalizing', progress.readyToFinishAt ?? progress.sealedAt);
      return;
    }

    for (const clock of progress.clocks) {
      if (!states.includes(clock.state)) continue;
      this.observe(clock.state, clock.since);
      if (clock.state === 'ready' && !held) this.observe('ready_unpaused', clock.since);
    }
  }

  publish(metrics: MetricsService) {
    metrics.setGauge('gaia.agent_teams.sample_time', this.now / 1000);
    metrics.setGauge('gaia.agent_teams.active', this.boards);
    metrics.setGauge('gaia.agent_teams.unobserved', this.missing);

    for (const [state, count] of Object.entries(this.workers)) {
      metrics.setGauge('gaia.agent_teams.workers', count, { state });
    }

    for (const state of states) {
      metrics.setGauge('gaia.agent_teams.backlog', this.counts.get(state) ?? 0, { state });
      metrics.setGauge('gaia.agent_teams.age_known', this.unknown.has(state) ? 0 : 1, { state });
      if (!this.unknown.has(state)) metrics.setGauge('gaia.agent_teams.oldest', this.ages.get(state) ?? 0, { state });
    }
  }
}

/** One bounded page per pair of queries, off the request path. Replicas observe the same pool. */
export async function sampleTeamHealth(db: Knex, metrics: MetricsService) {
  const health = new TeamHealth(Date.now());
  const options: Knex.TransactionConfig = db.client.config.client === 'pg'
    ? { isolationLevel: 'repeatable read', readOnly: true } : {};

  await db.transaction(async trx => {
    let after: string | undefined;

    for (;;) {
      const rows: Array<{ id: string; status: string; detail: string | null; progress?: string }> =
        await trx('subagent_boards as b').join('runs as r', 'r.id', 'b.rootRunId')
          .whereIn('b.status', ['active', 'sealed'])
          .modify(query => { if (after) query.where('b.rootRunId', '>', after); })
          .select('b.rootRunId as id', 'b.status', 'r.statusDetail as detail', field(trx, 'b.data', 'observation', 'progress'))
          .orderBy('b.rootRunId').limit(100);
      if (!rows.length) break;

      const children = await trx('subagent_board_pending as p').join('runs as r', 'r.id', 'p.childRunId')
        .whereIn('p.rootRunId', rows.map(row => row.id)).whereIn('r.status', ['queued', 'running'])
        .select('p.rootRunId', 'r.status', 'r.statusDetail', 'r.createdAt');
      const byParent = new Map<string, Array<{ state: string; createdAt: number }>>();

      for (const child of children) {
        const list = byParent.get(child.rootRunId) ?? [];
        list.push({ state: child.statusDetail ?? child.status, createdAt: new Date(child.createdAt).getTime() });
        byParent.set(child.rootRunId, list);
      }

      for (const row of rows) {
        health.add(row.status, row.detail, row.progress ? JSON.parse(row.progress) : undefined, byParent.get(row.id) ?? []);
      }

      if (rows.length < 100) break;
      after = rows.at(-1)!.id;
    }
  }, options);

  health.publish(metrics);
}
