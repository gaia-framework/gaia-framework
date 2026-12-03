import type { Knex } from 'knex';

/** The caller names the owning Computer table c and locks it before closing admission. */
export function quiescentHostedComputers(query: Knex.QueryBuilder, idleBefore?: Date) {
  query.whereNotExists(function () {
    this.select(1).from('workspace_runs as w').whereRaw('?? = ??', ['w.computerId', 'c.id'])
      .where(builder => builder.whereIn('w.status', ['starting', 'queued', 'running', 'deleting'])
        .orWhereNotNull('w.runnerId').orWhereNotNull('w.lifecycleLeaseOwner'));
  }).whereNotExists(function () {
    this.select(1).from('workspace_machine_operations as o').whereRaw('?? = ??', ['o.computerId', 'c.id'])
      .whereIn('o.state', ['prepared', 'accepted', 'outcome_unknown']);
  }).whereNotExists(function () {
    this.select(1).from('workspace_gui_controls as g').join('workspace_runs as w', 'g.workspaceId', 'w.id')
      .whereRaw('?? = ??', ['w.computerId', 'c.id']).whereRaw('?? = ??', ['w.generation', 'g.generation']).whereNot('w.status', 'deleted')
      .whereRaw("(g.document->'controller'->>'kind' = 'human' OR g.document->>'pendingInput' IS NOT NULL)");
  }).whereNotExists(function () {
    this.select(1).from('workspace_gui_activities as a').join('workspace_runs as w', 'a.workspaceId', 'w.id')
      .whereRaw('?? = ??', ['w.computerId', 'c.id']).whereRaw('?? = ??', ['w.generation', 'a.generation']).whereNot('w.status', 'deleted');
  }).whereNotExists(function () {
    this.select(1).from('runs as r').join('run_execution_snapshots as s', 's.runId', 'r.id')
      .whereRaw('?? = ??', ['r.userId', 'c.userId']).whereRaw("s.payload->>'computerId' = c.id::text")
      .whereIn('r.status', ['queued', 'running']);
  });
  if (idleBefore) {
    query.where('c.status', 'ready').where('c.updatedAt', '<', idleBefore).whereNotExists(function () {
      this.select(1).from('workspace_runs as w').whereRaw('?? = ??', ['w.computerId', 'c.id'])
        .whereRaw('greatest(w."createdAt", w."lastActivityAt", w."finishedAt") >= ?', [idleBefore]);
    }).whereNotExists(function () {
      this.select(1).from('runs as r').join('run_execution_snapshots as s', 's.runId', 'r.id')
        .whereRaw('?? = ??', ['r.userId', 'c.userId']).whereRaw("s.payload->>'computerId' = c.id::text").where('r.updatedAt', '>=', idleBefore);
    });
  }
  return query;
}
