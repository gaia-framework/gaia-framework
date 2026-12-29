import type { Knex } from 'knex';
import { createHash } from 'node:crypto';
import { SubagentStateError, type SubagentWaitDelivery, type SubagentWaitRequest, type SubagentWaitSelection } from '../../../../domain/models/subagents/Subagent.js';
import { assertRunExecutionFence } from '../../dao/knex/RunExecutionFence.js';
import type { RunExecutionAuthority } from '../../../../domain/models/runs/RunExecutionSettings.js';

const terminal = ['completed', 'failed', 'cancelled'];
const decode = <T>(value: unknown): T => (typeof value === 'string' ? JSON.parse(value) : value) as T;
// Below SQLite's compound-select and parameter limits for the two-column wait_runs insert.
const selectionLimit = 400;
type Selection = Pick<SubagentWaitSelection, 'childRunIds' | 'hasMore'>;

/** Shared by the dispatch sweep, per-parent readiness and persistent recovery before pagination. */
export function readySubagentWaits(db: Knex, now: Date, observe = false): Knex.QueryBuilder {
  const children = db('subagent_wait_runs as d')
    .leftJoin('runs as child', 'child.id', 'd.childRunId')
    .whereRaw('?? = ??', ['d.parentRunId', 'w.parentRunId']);
  const unfinished = children.clone().where(q => q.whereNull('child.id')
    .orWhereNotIn('child.status', terminal).orWhereRaw('?? <> ??', ['child.userId', 'w.userId']));
  const newResults = children.clone().whereRaw('?? = ??', ['child.userId', 'w.userId']).whereIn('child.status', terminal)
    .whereNotExists(db('subagent_observations as o').whereRaw('?? = ??', ['o.parentRunId', 'w.parentRunId'])
      .whereRaw('?? = ??', ['o.userId', 'w.userId']).whereRaw('?? = ??', ['o.childRunId', 'd.childRunId']));
  const reports = children.clone().join('subagent_reports as p', join =>
    join.on('p.childRunId', 'd.childRunId').andOn('p.parentRunId', 'd.parentRunId'))
    .whereRaw('?? = ??', ['p.userId', 'w.userId']).whereRaw('?? = ??', ['child.userId', 'w.userId']).whereNull('p.deliveredBy');
  const edits = db('subagent_boards as b').whereRaw('?? = ??', ['b.rootRunId', 'w.parentRunId'])
    .whereRaw('?? = ??', ['b.userId', 'w.userId']).whereNotNull('b.wakeRevision').where('b.status', 'active');

  const query = db('subagent_waits as w').whereNot('w.reason', 'team_owner').where(q => q.where('w.timeoutAt', '<=', now.getTime())
    .orWhereNotExists(unfinished).orWhereExists(reports)
    .orWhere(any => any.where('w.matchMode', 'any').whereExists(newResults))
    .orWhere(board => board.where('w.reason', 'tool_wait').whereExists(edits)));

  if (!observe) return query;

  // Only project clocks when the engine checks a single parent for resumption. Never time an edit wake from a child's clock.
  return query.select({
    lastCompletion: children.clone().max('child.completedAt'),
    firstUnseen: newResults.clone().min('child.completedAt'),
    reportAt: reports.clone().min('p.createdAt'),
    editWake: edits.clone().select('b.wakeRevision').limit(1),
    unfinished: unfinished.clone().select('d.childRunId').limit(1),
    missingClock: children.clone().whereIn('child.status', terminal).whereNull('child.completedAt')
      .select('d.childRunId').limit(1),
  });
}

function key(request: SubagentWaitRequest) {
  return { parentRunId: request.parentRunId, userId: request.userId, invocationId: request.invocationId };
}

async function freezeSelection(trx: Knex.Transaction, request: SubagentWaitRequest): Promise<Selection & { delivery?: SubagentWaitDelivery }> {
  const { userId, parentRunId, subagentIds, invocationId, matchMode } = request;
  const requestHash = createHash('sha256').update(JSON.stringify([matchMode, subagentIds])).digest('hex');
  const existing = invocationId ? await trx('subagent_wait_selections').where(key(request)).first() : undefined;

  if (existing) {
    if (existing.requestHash !== requestHash) throw new SubagentStateError('idempotency_conflict');
    return { ...decode<Selection>(existing.selection), delivery: existing.delivery ? decode(existing.delivery) : undefined };
  }

  const query = trx('subagent_admissions as a').where({ 'a.userId': userId, 'a.parentRunId': parentRunId })
    .whereIn('a.subagentId', [...subagentIds]).select('a.runId');
  const unseen = await query.clone().whereNotExists(trx('subagent_observations as o')
    .where({ 'o.userId': userId, 'o.parentRunId': parentRunId }).whereRaw('?? = ??', ['o.childRunId', 'a.runId']))
    .orderBy('a.createdAt').orderBy('a.runId').limit(selectionLimit + 1);
  const selected = unseen.length ? unseen.slice(0, selectionLimit)
    : (await query.orderBy('a.createdAt', 'desc').orderBy('a.runId', 'desc').limit(100)).reverse();
  const selection = { childRunIds: selected.map(row => String(row.runId)), hasMore: unseen.length > selectionLimit };

  if (invocationId) await trx('subagent_wait_selections').insert({ ...key(request), requestHash, selection: JSON.stringify(selection) });
  return selection;
}

async function lockParent(trx: Knex.Transaction, request: SubagentWaitRequest, authority?: RunExecutionAuthority) {
  if (authority) {
    if (authority.runId !== request.parentRunId) throw new SubagentStateError('not_found');
    await assertRunExecutionFence(trx, authority);
  }

  const changed = await trx('runs').where({ id: request.parentRunId, userId: request.userId })
    .whereIn('status', ['queued', 'running']).whereNull('cancelRequestedAt').update({ updatedAt: trx.ref('updatedAt') });
  if (!changed) throw new SubagentStateError('parent_closed');
}

export async function selectSubagentWait(db: Knex, request: SubagentWaitRequest, authority?: RunExecutionAuthority): Promise<SubagentWaitSelection> {
  return await db.transaction(async trx => {
    await lockParent(trx, request, authority);
    const selection = await freezeSelection(trx, request);
    const { userId, parentRunId } = request;
    const rows = await trx('runs as r')
      .leftJoin('subagent_observations as o', join => join.on('o.childRunId', 'r.id').andOn('o.userId', 'r.userId')
        .andOnVal('o.parentRunId', parentRunId))
      .where('r.userId', userId).whereIn('r.id', selection.childRunIds)
      .select('r.id', 'r.status', 'o.childRunId as observed');
    const states = new Map(rows.map(row => [String(row.id), row]));
    if (states.size !== selection.childRunIds.length) throw new SubagentStateError('not_found');

    const board = await trx('subagent_boards').where({ userId, rootRunId: parentRunId, status: 'active' }).first('wakeRevision');
    return {
      ...selection,
      pendingChildRunIds: selection.childRunIds.filter(id => !terminal.includes(states.get(id).status)),
      settledChildRunIds: selection.childRunIds.filter(id => terminal.includes(states.get(id).status) && !states.get(id).observed),
      ...(board?.wakeRevision != null ? { boardRevision: Number(board.wakeRevision) } : {}),
    };
  });
}

export async function saveSubagentWaitDelivery(db: Knex, request: SubagentWaitRequest, delivery: SubagentWaitDelivery,
  authority?: RunExecutionAuthority): Promise<SubagentWaitDelivery> {
  if (!request.invocationId) return delivery;

  return await db.transaction(async trx => {
    await lockParent(trx, request, authority);
    const updated = await trx('subagent_wait_selections').where(key(request)).whereNull('delivery')
      .update({ delivery: JSON.stringify(delivery) });
    if (!updated) {
      const current = await trx('subagent_wait_selections').where(key(request)).first('delivery');
      if (!current?.delivery) throw new SubagentStateError('not_found');
      return decode<SubagentWaitDelivery>(current.delivery);
    }

    if (delivery.boardRevision !== undefined) {
      await trx('subagent_boards').where({ userId: request.userId, rootRunId: request.parentRunId,
        wakeRevision: delivery.boardRevision }).update({ wakeRevision: null });
    }
    return delivery;
  });
}
