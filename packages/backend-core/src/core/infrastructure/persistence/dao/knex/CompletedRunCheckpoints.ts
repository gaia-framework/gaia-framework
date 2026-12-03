import type { Knex } from 'knex';

/** A committed final response replaces the last replay boundary. Keep its tool receipts and provider history intact. */
export async function consumeCompletedRunCheckpoints(transaction: Knex.Transaction, runId: string): Promise<number> {
  const postgres = transaction.client.config.client === 'pg';
  const calls = postgres ? 'jsonb_array_elements("toolCalls")' : 'json_each("toolCalls")';
  const status = postgres ? "call.value->>'executionStatus'"
    : "CASE WHEN call.type = 'object' THEN json_extract(call.value, '$.executionStatus') END";
  const completed = transaction('runs').select('id').where({ id: runId, status: 'completed' });
  const consumedAt = new Date();

  return await transaction('run_approval_checkpoints')
    .where({ runId, durableExecution: true, status: 'executing' })
    .whereExists(completed)
    .whereRaw(postgres ? 'jsonb_array_length("toolCalls") > 0' : 'json_array_length("toolCalls") > 0')
    .whereRaw(`NOT EXISTS (SELECT 1 FROM ${calls} AS call
      WHERE COALESCE(${status}, '') NOT IN ('succeeded', 'failed', 'skipped'))`)
    .update({ status: 'consumed', consumedAt, updatedAt: consumedAt });
}
