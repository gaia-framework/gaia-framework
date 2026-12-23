import type { Knex } from 'knex';
import type { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import { usage } from '../runs/inspectionFields.js';
import { requestUsage, summarize } from '../../../../application/services/runs/inspectionUsage.js';

/** A bounded close-time snapshot. Subsequent provider adjustments remain authoritative in the inspector. */
export async function observeTeamUsage(
  db: Knex,
  metrics: MetricsService,
  userId: string,
  rootRunId: string,
  revisions: Set<string>,
) {
  const rows = await db('subagent_usage_reservations').where({ rootRunId, userId })
    .select('runId', 'createdAt', 'actualUsage', 'estimatedCostMicroUnits').limit(501);

  if (rows.length > 500) {
    metrics.incrementCounter('gaia.agent_teams.usage_omitted', 1, { reason: 'limit' });
    return;
  }

  const groups = new Map<string, typeof rows>();

  for (const row of rows) {
    const role = row.runId === rootRunId ? 'lead' : 'worker';
    const group = revisions.has(row.runId) ? 'revision' : role;
    const requests = groups.get(group) ?? [];
    requests.push(row);
    groups.set(group, requests);
  }

  for (const [role, requests] of groups) {
    const totals = summarize(requests.map(row => requestUsage({
      createdAt: row.createdAt,
      actualUsage: usage(row.actualUsage),
      estimatedCostMicroUnits: row.estimatedCostMicroUnits == null ? undefined : Number(row.estimatedCostMicroUnits),
    })));

    metrics.incrementCounter('gaia.agent_teams.requests', totals.reservations, { role });
    metrics.incrementCounter('gaia.agent_teams.missing_tokens', totals.missingTokenReports, { role });
    metrics.incrementCounter('gaia.agent_teams.unpriced', totals.unpriced, { role });

    for (const [source, amount] of [['reported', totals.reportedCostMicroUnits], ['estimated', totals.estimatedCostMicroUnits]] as const) {
      if (amount != null) metrics.incrementCounter('gaia.agent_teams.cost_microunits', amount, { role, source });
    }
    for (const [direction, value] of [['input', totals.inputTokens], ['output', totals.outputTokens]] as const) {
      if (value != null) metrics.incrementCounter('gaia.agent_teams.tokens', value, { role, direction });
    }
  }
}
