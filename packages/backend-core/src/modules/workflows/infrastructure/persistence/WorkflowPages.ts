import type { Knex } from 'knex';
import { WorkflowError } from '../../domain/Workflow.js';
import type { WorkflowPageQuery, ExecutionPageQuery } from '../../domain/WorkflowPaging.js';
import { definitionRow, executionRow, type DefinitionRow, type ExecutionRow } from './WorkflowRows.js';

const badCursor = () => new WorkflowError(400, 'workflow_cursor_invalid', 'Invalid pagination cursor');
function fromCursor(value: string): [string, string] {
  if (value.length > 512) throw badCursor();
  try {
    const parts: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!Array.isArray(parts) || parts.length !== 2 || parts.some((p) => typeof p !== 'string')) throw badCursor();
    const [time, id] = parts;
    if (id.length > 160 || new Date(time).toISOString() !== time) throw badCursor();
    return [time, id];
  } catch {
    throw badCursor();
  }
}
function bounds(options: WorkflowPageQuery) {
  const limit = options.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw new WorkflowError(400, 'workflow_limit_invalid', 'Limit must be between 1 and 100');
  return limit;
}
function queryPage(db: Knex, table: string, column: string, userId: string, options: WorkflowPageQuery) {
  const q = db(table)
    .where({ userId })
    .orderBy(column, 'desc')
    .orderBy('id', 'desc')
    .limit(bounds(options) + 1);
  if (options.cursor) {
    const [at, id] = fromCursor(options.cursor);
    q.where((b) => b.where(column, '<', at).orWhere((n) => n.where(column, at).where('id', '<', id)));
  }
  if (options.status) q.where({ status: options.status });
  if (options.projectId) q.where({ projectId: options.projectId });
  return q;
}
function page<R extends { id: string }, D>(rows: R[], limit: number, decode: (r: R) => D, timestamp: (r: R) => string) {
  const visible = rows.slice(0, limit);
  const tail = visible.at(-1);
  const cursor =
    rows.length > limit && tail ? Buffer.from(JSON.stringify([timestamp(tail), tail.id])).toString('base64url') : null;
  return { items: visible.map(decode), nextCursor: cursor };
}
export async function workflowPage(db: Knex, owner: string, options: WorkflowPageQuery) {
  const query = queryPage(db, 'workflows', 'updatedAt', owner, options);
  const search = options.search?.trim();
  if (search) {
    const literal = search.replace(/[!%_]/g, '!$&');
    query.whereRaw("lower(??) like lower(?) escape '!'", ['name', `%${literal}%`]);
  }
  const rows: DefinitionRow[] = await query;
  return page(rows, bounds(options), definitionRow, (r) => r.updatedAt);
}
export async function executionPage(db: Knex, owner: string, options: ExecutionPageQuery) {
  const q = queryPage(db, 'workflow_executions', 'createdAt', owner, options);
  if (options.workflowId) q.where({ workflowId: options.workflowId });
  if (options.parentExecutionId) q.where({ parentExecutionId: options.parentExecutionId });
  if (options.since) q.where('createdAt', '>=', asIso(options.since));
  if (options.until) q.where('createdAt', '<=', asIso(options.until));
  const rows: ExecutionRow[] = await q;
  return page(rows, bounds(options), executionRow, (r) => r.createdAt);
}
function asIso(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new WorkflowError(400, 'workflow_filter_invalid', 'Invalid timestamp');
  return date.toISOString();
}
