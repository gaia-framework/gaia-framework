import type { Knex } from 'knex';
import type { ExecutionRow } from './WorkflowRows.js';

/** Append while holding the execution row lock. Temporal dispatch observes this sequence to wake parked workflows. */
export async function appendWorkflowEvent(
  trx: Knex.Transaction,
  run: Pick<ExecutionRow, 'id' | 'sequence'>,
  type: string,
  stepId: string | null,
  payload: unknown,
  at: string,
) {
  const sequence = Number(run.sequence) + 1;
  await trx('workflow_events').insert({
    executionId: run.id,
    sequence,
    type,
    stepId,
    payload: JSON.stringify(payload),
    createdAt: at,
  });
  await trx('workflow_executions').where({ id: run.id }).update({ sequence });
}
