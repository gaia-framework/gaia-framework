import type { Knex } from 'knex';
import type { MetricsService } from '../../../../core/domain/ports/metrics/MetricsService.js';

const activeStates = ['pending', 'running', 'waiting', 'cancelling', 'needs_attention'];

interface StateRow {
  runtimeProfile: string;
  status: string;
  total: number | string;
  oldest: string;
}

export class WorkflowRuntimeMetrics {
  constructor(
    private readonly db: Knex,
    private readonly metrics: MetricsService,
    private readonly profiles: string[],
  ) {}

  availability(profile: string, available: boolean) {
    this.metrics.setGauge('workflow_runtime_available', Number(available), { profile });
  }

  async sample(now: number) {
    const rows = (await this.db('workflow_executions')
      .whereIn('status', activeStates)
      .groupBy('runtimeProfile', 'status')
      .select('runtimeProfile', 'status')
      .count({ total: '*' })
      .min({ oldest: 'updatedAt' })) as StateRow[];
    for (const profile of this.profiles) {
      for (const status of activeStates) {
        const attributes = { profile, status };
        const row = rows.find((entry) => entry.runtimeProfile === profile && entry.status === status);
        this.metrics.setGauge('workflow_active_count', Number(row?.total ?? 0), attributes);
        this.metrics.setGauge(
          'workflow_oldest_state_age_ms',
          row ? Math.max(0, now - Date.parse(row.oldest)) : 0,
          attributes,
        );
      }
    }
    for (const profile of this.profiles) await this.sampleBacklog(profile, now);
    const gaps = await this.db('workflow_bindings')
      .where({ status: 'needs_attention', lastError: 'workflow_source_gap' })
      .count({ total: '*' })
      .first();
    this.metrics.setGauge('workflow_trigger_gap_count', Number(gaps?.total ?? 0));
  }
  private async sampleBacklog(profile: string, now: number) {
    const iso = new Date(now).toISOString();
    const active = this.db('workflow_executions').where({ runtimeProfile: profile }).whereIn('status', activeStates);
    const [due, leases, approval, projection] = await Promise.all([
      active.clone().where('readyAt', '<=', iso).min({ oldest: 'readyAt' }).first(),
      active.clone().whereNotNull('leaseToken').where('leaseUntil', '<=', iso).count({ total: '*' }).first(),
      this.db('workflow_effect_operations as op')
        .join('workflow_executions as e', 'e.id', 'op.executionId')
        .where({ 'e.runtimeProfile': profile, 'op.status': 'pending' })
        .whereIn('e.status', activeStates)
        .min({ oldest: 'op.createdAt' })
        .first(),
      this.db('workflow_temporal_starts as r')
        .join('workflow_executions as e', 'e.id', 'r.executionId')
        .where({ 'e.runtimeProfile': profile })
        .whereIn('e.status', activeStates)
        .whereRaw('?? < ??', ['r.notifiedSequence', 'e.sequence'])
        .min({ oldest: 'e.updatedAt' })
        .first(),
    ]);
    const age = (v: unknown) => (typeof v === 'string' ? Math.max(0, now - Date.parse(v)) : 0);
    this.metrics.setGauge('workflow_oldest_due_ms', age(due?.oldest), { profile });
    this.metrics.setGauge('workflow_expired_leases', Number(leases?.total ?? 0), { profile });
    this.metrics.setGauge('workflow_oldest_approval_ms', age(approval?.oldest), { profile });
    this.metrics.setGauge('workflow_projection_lag_ms', age(projection?.oldest), { profile });
  }
}
