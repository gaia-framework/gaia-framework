import type { Knex } from 'knex';
import type { ConversationRecords } from '../../../../application/services/runs/RunInspectionReader.js';
import type { RunVersions } from '../../../../application/dtos/runs/RunInspectionDto.js';
import { releaseLabel } from '../../../../../shared/utils/diagnostics/release.js';
import { counter, field, optionalDate, usage } from './inspectionFields.js';

const pageSize = 100;
const childLimit = 700;
const requestLimit = 5000;

// Do not surface arbitrary metadata or substitute the current release on old records.
export function readVersions(value: unknown): RunVersions | undefined {
  if (!value) return undefined;

  try {
    const source = typeof value === 'string' ? JSON.parse(value) : value;
    const result: RunVersions = {};

    for (const key of ['instructions', 'tools', 'settings', 'agent'] as const) {
      if (typeof source[key] === 'string' && /^[0-9a-f]{16}$/.test(source[key])) result[key] = source[key];
    }

    if (typeof source.release === 'string' && releaseLabel(source.release) !== 'unknown') result.release = source.release;

    return Object.keys(result).length ? result : undefined;
  } catch {
    return undefined;
  }
}

async function conversationRoots(db: Knex, userId: string, conversationId: string, before?: string) {
  const owner = { 'r.userId': userId, 'r.conversationId': conversationId };
  const query = db('runs as r').where(owner).whereNull('r.parentRunId');

  if (before) {
    // Keep full database timestamp precision and use id as the stable tie breaker.
    const cursor = query.clone().where('r.id', before).select('r.createdAt', 'r.id');
    if (!(await cursor.clone().first())) return null;

    query.whereRaw('(??, ??) < (?)', ['r.createdAt', 'r.id', cursor]);
  }

  // The latest context in an attempt can include tool outputs. Only use an explicit
  // first measurement, never a later total or the sum of billed input tokens.
  const initial = db('run_operation_batches as b')
    .whereRaw('?? = ??', ['b.runId', 'r.id'])
    .select(field(db, 'b.diagnostics', 'context.firstPreparedInputTokens', 'tokens'))
    .whereRaw(db.client.config.client === 'pg'
      ? "b.diagnostics::jsonb #>> '{context,firstPreparedInputTokens}' IS NOT NULL"
      : "json_extract(b.diagnostics, '$.context.firstPreparedInputTokens') IS NOT NULL")
    .orderBy('b.createdAt').orderBy('b.id').limit(1);

  return query.leftJoin('run_execution_snapshots as s', 's.runId', 'r.id')
    .select('r.id', 'r.status', 'r.createdAt', 'r.completedAt', 's.inspectionVersions',
      initial.as('inputContextTokens'),
      field(db, 's.payload', 'model', 'model'),
      field(db, 's.payload', 'trimmedMessageHistory', 'historyMessages', true))
    .orderBy('r.createdAt', 'desc').orderBy('r.id', 'desc').limit(pageSize + 1);
}

/** All reads share one owner-scoped snapshot. Work is bounded independently of the length of a chat. */
export async function readConversation(
  client: Knex, userId: string, conversationId: string, before?: string,
): Promise<ConversationRecords | null> {
  const options: Knex.TransactionConfig = client.client.config.client === 'pg'
    ? { isolationLevel: 'repeatable read', readOnly: true } : {};

  return client.transaction(async db => {
    const owned = await db('conversations').where({ id: conversationId, userId }).first('id');
    if (!owned) return null;

    const rows = await conversationRoots(db, userId, conversationId, before);
    if (!rows) return null;

    const roots = rows.slice(0, pageSize).map(row => ({
      id: row.id,
      model: row.model ?? undefined,
      status: row.status,
      createdAt: new Date(row.createdAt),
      completedAt: optionalDate(row.completedAt),
      inputContextTokens: counter(row.inputContextTokens),
      historyMessages: counter(row.historyMessages),
      versions: readVersions(row.inspectionVersions),
    }));
    const rootIds = roots.map(row => row.id);
    const descendants = await db('runs').where({ userId }).whereIn('rootRunId', rootIds)
      .whereNotNull('parentRunId').select('id', 'rootRunId')
      .orderBy('createdAt', 'desc').orderBy('id', 'desc').limit(childLimit + 1);
    const children = descendants.slice(0, childLimit);
    const ids = rootIds.concat(children.map(row => row.id));
    const tools = await db('tool_invocations').whereIn('runId', ids)
      .select('runId').count<Array<{ runId: string; count: number | string }>>({ count: '*' }).groupBy('runId');
    const requests = await db('subagent_usage_reservations').where({ userId }).whereIn('runId', ids)
      .select('runId', 'actualUsage', 'estimatedCostMicroUnits', 'requestModel', 'createdAt')
      .orderBy('createdAt', 'desc').orderBy('id', 'desc').limit(requestLimit + 1);

    return {
      roots,
      children,
      tools: tools.map(row => ({ runId: row.runId, count: Number(row.count) })),
      requests: requests.slice(0, requestLimit).map(request => ({
        runId: request.runId,
        model: request.requestModel ?? undefined,
        createdAt: new Date(request.createdAt),
        actualUsage: usage(request.actualUsage),
        estimatedCostMicroUnits: counter(request.estimatedCostMicroUnits),
      })),
      partial: descendants.length > childLimit || requests.length > requestLimit || roots.some(row => !row.model),
      nextBefore: rows.length > pageSize ? rootIds.at(-1) : undefined,
    };
  }, options);
}
