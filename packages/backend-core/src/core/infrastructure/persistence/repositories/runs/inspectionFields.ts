import type { Knex } from 'knex';
import type { ModelRequestUsage } from '../../../../domain/models/runs/ModelRequestUsage.js';

export function counter(value: unknown): number | undefined {
  const number = Number(value);

  return value != null && Number.isSafeInteger(number) && number >= 0 ? number : undefined;
}

export function optionalDate(value?: Date | null): Date | undefined {
  return value == null ? undefined : new Date(value);
}

export function usage(value: string | ModelRequestUsage | null): ModelRequestUsage | undefined {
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
export function field(db: Knex, column: string, path: string, alias: string, length = false) {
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

// The ten most recent batches in a run detail can omit its first measured input.
// Project that measurement separately in both views, without reading later tool totals.
export function initialContext(db: Knex) {
  const measured = db.client.config.client === 'pg'
    ? "jsonb_typeof(b.diagnostics::jsonb #> '{context,firstPreparedInputTokens}') = 'number'"
    : "CASE WHEN json_valid(b.diagnostics) THEN json_type(b.diagnostics, '$.context.firstPreparedInputTokens') = 'integer' ELSE 0 END";

  return db('run_operation_batches as b')
    .whereRaw('?? = ??', ['b.runId', 'r.id'])
    .whereRaw(measured)
    .select(field(db, 'b.diagnostics', 'context.firstPreparedInputTokens', 'tokens'))
    .orderBy('b.createdAt').orderBy('b.id').limit(1)
    .as('inputContextTokens');
}
