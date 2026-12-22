import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import type { InspectionRecords, RunInspectionReader } from '../../../../application/services/runs/RunInspectionReader.js';
import type { ModelRequestUsage } from '../../../../domain/models/runs/ModelRequestUsage.js';
import CoreTypes from '../../../di/types.js';
import { RunDiagnosticsSchema } from '../../../models/runs/RunDiagnosticsSchema.js';
import type { RunDiagnostics, RunFeedback } from '../../../../application/dtos/runs/RunInspectionDto.js';

const limit = 100;
const stateEvents = [
  'run.created', 'run.failed', 'run.waiting_for_subagents', 'run.waiting_for_budget', 'run.recovery_required',
  'run.waiting_for_voice_context', 'run.cancel_requested',
];

function counter(value: unknown): number | undefined {
  const number = Number(value);

  return value != null && Number.isSafeInteger(number) && number >= 0 ? number : undefined;
}

function optionalDate(value?: Date | null): Date | undefined {
  return value == null ? undefined : new Date(value);
}

function usage(value: string | ModelRequestUsage | null): ModelRequestUsage | undefined {
  if (!value) return undefined;

  const report: ModelRequestUsage = typeof value === 'string' ? JSON.parse(value) : value;

  return {
    inputTokens: counter(report.inputTokens),
    outputTokens: counter(report.outputTokens),
    cachedInputTokens: counter(report.cachedInputTokens),
    reasoningOutputTokens: counter(report.reasoningOutputTokens),
    costMicroUnits: counter(report.costMicroUnits),
  };
}

// Project scalar values and array lengths inside the database, including for large snapshots.
function field(db: Knex, column: string, path: string, alias: string, length = false) {
  if (db.client.config.client === 'pg') {
    const accessor = length ? 'jsonb_extract_path' : 'jsonb_extract_path_text';
    const segments = path.split('.');
    const expression = accessor + '(??::jsonb, ' + segments.map(() => '?').join(', ') + ')';

    return db.raw((length ? "jsonb_array_length(nullif(" + expression + ", 'null'::jsonb))" : expression) + ' as ??',
      [column, ...segments, alias]);
  }

  if (length) {
    return db.raw("case when json_type(??, ?) = 'array' then json_array_length(??, ?) end as ??",
      [column, '$.' + path, column, '$.' + path, alias]);
  }

  return db.raw('json_extract(??, ?) as ??', [column, '$.' + path, alias]);
}

async function admission(db: Knex, userId: string, runId: string) {
  return db('runs as r')
    .leftJoin('run_execution_snapshots as s', 's.runId', 'r.id')
    .leftJoin('run_continuations as c', 'c.runId', 'r.id')
    .where({ 'r.id': runId, 'r.userId': userId })
    .first(
      'r.id', 'r.status', 'r.statusDetail', 'r.origin', 'r.createdAt', 'r.completedAt',
      field(db, 's.payload', 'model', 'model'),
      field(db, 's.payload', 'contextScope.mode', 'scope'),
      field(db, 's.payload', 'trimmedMessageHistory', 'historyMessages', true),
      field(db, 's.payload', 'tools', 'availableTools', true),
      field(db, 's.payload', 'memoryContextRange.claims', 'memoryClaims', true),
      field(db, 's.payload', 'traceContext.traceId', 'admissionTraceId'),
      field(db, 'c.state', 'compactions', 'compactions'),
      field(db, 'c.state', 'contextCountingSkips', 'contextCountingSkips'),
    );
}

function snapshot(row: Awaited<ReturnType<typeof admission>>): InspectionRecords['snapshot'] {
  if (!row.model) return undefined;

  return {
    model: row.model,
    scope: row.scope ?? undefined,
    historyMessages: counter(row.historyMessages),
    availableTools: counter(row.availableTools),
    memoryClaims: counter(row.memoryClaims),
    admissionTraceId: /^[0-9a-f]{32}$/u.test(row.admissionTraceId) ? row.admissionTraceId : undefined,
  };
}

// Scope every generation independently. Bound depth, fan-out and total usage rows.
async function descendants(db: Knex, userId: string, runId: string) {
  const nodes: NonNullable<InspectionRecords['descendants']> = [];
  const visited = new Set([runId]);
  let parents = [runId];
  let partialTree = false;

  for (let depth = 0; parents.length && depth < 8; depth++) {
    const rows = await db('runs as r')
      .leftJoin('run_execution_snapshots as s', 's.runId', 'r.id')
      .where('r.userId', userId).whereIn('r.parentRunId', parents)
      .select('r.id', 'r.parentRunId', 'r.status', 'r.createdAt', 'r.completedAt', field(db, 's.payload', 'model', 'model'))
      .orderBy('r.createdAt').orderBy('r.id').limit(64 - nodes.length);

    parents = [];
    for (const row of rows) {
      if (visited.has(row.id) || nodes.length >= 63) {
        partialTree = true;
        continue;
      }

      nodes.push({
        id: row.id, parentRunId: row.parentRunId, model: row.model ?? undefined, status: row.status,
        createdAt: new Date(row.createdAt), completedAt: optionalDate(row.completedAt), reservations: [],
      });
      parents.push(row.id);
      visited.add(row.id);
    }
    if (partialTree) break;
  }

  const index = new Map(nodes.map(n => [n.id, n]));
  const rows = await db('subagent_usage_reservations').where({ userId }).whereIn('runId', [...index.keys()])
    .select('runId', 'createdAt', 'actualUsage', 'estimatedCostMicroUnits')
    .orderBy('createdAt', 'desc').orderBy('id', 'desc').limit(501);

  for (const row of rows.slice(0, 500)) {
    index.get(row.runId)?.reservations.push({
      createdAt: new Date(row.createdAt), actualUsage: usage(row.actualUsage),
      estimatedCostMicroUnits: counter(row.estimatedCostMicroUnits),
    });
  }

  return { descendants: nodes, partialTree: partialTree || parents.length > 0 || rows.length > 500 };
}

function readBatch(value: unknown): RunDiagnostics | undefined {
  try {
    const parsed = RunDiagnosticsSchema.safeParse(typeof value === 'string' ? JSON.parse(value) : value);
    return parsed.success ? parsed.data : undefined;
  } catch {
    // A damaged optional batch must not make the durable Run history unreadable.
    return undefined;
  }
}

async function diagnostics(db: Knex, runId: string): Promise<RunDiagnostics | undefined> {
  const rows = await db('run_operation_batches').where({ runId }).orderBy('createdAt', 'desc')
    .orderBy('id', 'desc').limit(11).select('diagnostics');
  if (!rows.length) return undefined;

  const operations: RunDiagnostics['operations'] = [];
  const context: Record<string, number> = {};
  const warnings = new Set<string>();
  let truncated = rows.length > 10;
  for (const row of rows.slice(0, 10).reverse()) {
    const batch = readBatch(row.diagnostics);
    if (!batch) {
      truncated = true;
      continue;
    }

    operations.push(...batch.operations);
    Object.assign(context, batch.context);
    for (const warning of batch.warnings) warnings.add(warning);
    truncated ||= batch.truncated;
  }

  operations.sort((a, b) => a.at.localeCompare(b.at));
  return { operations: operations.slice(-200), warnings: [...warnings], context, truncated: truncated || operations.length > 200 };
}

@injectable()
export class KnexRunInspectionReader implements RunInspectionReader {
  constructor(@inject(CoreTypes.KnexClient) private readonly db: Knex) {}

  async saveFeedback(userId: string, runId: string, feedback: RunFeedback) {
    return this.db.transaction(async db => {
      const run = await db('runs').where({ id: runId, userId })
        .whereIn('status', ['completed', 'failed', 'cancelled']).first('id');
      if (!run) return false;

      const rating = { rating: feedback.rating, reason: feedback.reason ?? null, updatedAt: new Date() };
      await db('run_feedback').insert({ runId, ...rating }).onConflict('runId').merge(rating);
      return true;
    });
  }

  async read(userId: string, runId: string): Promise<InspectionRecords | null> {
    const options: Knex.TransactionConfig = this.db.client.config.client === 'pg'
      ? { isolationLevel: 'repeatable read', readOnly: true } : {};

    return this.db.transaction(async db => {
      const row = await admission(db, userId, runId);

      if (!row) return null;

      // The owner check and all reads share one snapshot, including during deletion or retention.
      const recent = (table: string) => db(table).orderBy('createdAt', 'desc').orderBy('id', 'desc').limit(limit + 1);
      const events = await recent('run_events').where({ runId }).whereIn('type', stateEvents)
        .select('createdAt', 'type');
      // A child can have only message and completion events, which the state timeline omits.
      const hasRetainedEvents = events.length > 0 || Boolean(await db('run_events').where({ runId }).first('id'));
      const tools = await recent('tool_invocations').where({ runId })
        .select('createdAt', 'functionName', 'status');
      const approvals = await recent('run_approval_requests').where({ runId, userId })
        .select('createdAt', 'decidedAt', 'status');
      const children = await recent('runs').where({ parentRunId: runId, userId })
        .select('createdAt', 'id', 'completedAt', 'status');
      const reservations = await recent('subagent_usage_reservations').where({ runId, userId })
        .select('createdAt', 'actualUsage', 'reservedCostMicroUnits', 'estimatedCostMicroUnits');

      const rating = await db('run_feedback').where({ runId }).first('rating', 'reason');
      const failedAt = row.status === 'failed' ? events.find(event => event.type === 'run.failed')?.createdAt : undefined;

      return {
        diagnostics: await diagnostics(db, runId),
        feedback: rating && { rating: rating.rating, reason: rating.reason ?? undefined },
        ...(children.length ? await descendants(db, userId, runId) : {}),
        run: {
          id: row.id, status: row.status, statusDetail: row.statusDetail ?? undefined,
          origin: row.origin ?? undefined, createdAt: new Date(row.createdAt), completedAt: optionalDate(row.completedAt ?? failedAt),
        },
        snapshot: snapshot(row),
        continuation: { compactions: counter(row.compactions), contextCountingSkips: counter(row.contextCountingSkips) },
        hasRetainedEvents,
        events: events.slice(0, limit).map(event => ({ ...event, createdAt: new Date(event.createdAt) })),
        tools: tools.slice(0, limit).map(tool => ({ ...tool, createdAt: new Date(tool.createdAt) })),
        approvals: approvals.slice(0, limit).map(approval => ({
          ...approval, createdAt: new Date(approval.createdAt), decidedAt: optionalDate(approval.decidedAt),
        })),
        children: children.slice(0, limit).map(child => ({
          ...child, createdAt: new Date(child.createdAt), completedAt: optionalDate(child.completedAt),
        })),
        reservations: reservations.slice(0, limit).map(request => ({
          createdAt: new Date(request.createdAt),
          actualUsage: usage(request.actualUsage),
          reservedCostMicroUnits: counter(request.reservedCostMicroUnits),
          estimatedCostMicroUnits: counter(request.estimatedCostMicroUnits),
        })),
        truncated: [events, tools, approvals, children, reservations].some(rows => rows.length > limit),
      };
    }, options);
  }
}
