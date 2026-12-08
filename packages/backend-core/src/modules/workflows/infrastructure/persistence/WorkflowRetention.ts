import type { Knex } from 'knex';
import { compactWorkflowOperationPayloads } from '../execution/WorkflowOperationJournal.js';
import { terminalReceipt } from './WorkflowTerminalRecovery.js';

const terminalStatuses = ['completed', 'failed', 'cancelled'];
export async function pruneWorkflowHistory(db: Knex, cutoff: string, limit: number) {
  const date = new Date(cutoff);
  if (!Number.isFinite(date.getTime()) || !Number.isSafeInteger(limit) || limit < 1) return 0;
  const candidates = await db('workflow_executions as execution')
    .join('workflow_executions as root', 'root.id', 'execution.rootExecutionId')
    .whereNull('execution.historyPrunedAt')
    .whereIn('execution.status', terminalStatuses)
    .whereIn('root.status', terminalStatuses)
    .where('root.updatedAt', '<', date.toISOString())
    .where('execution.updatedAt', '<', date.toISOString())
    .orderBy('execution.updatedAt')
    .orderBy('execution.id')
    .limit(Math.min(limit, 100))
    .select('execution.id', 'execution.sequence', 'execution.runtimeKind');
  let total = 0;
  for (const row of candidates) {
    const receipt = row.runtimeKind === 'temporal' ? await terminalReceipt(db, row.id) : null;
    const compacted = await db.transaction(async (trx) => {
      const changed = await trx('workflow_executions')
        .where({ id: row.id, sequence: row.sequence })
        .whereIn('status', terminalStatuses)
        .whereNull('historyPrunedAt')
        .update({
          ...(receipt ? { terminalReceipt: JSON.stringify(receipt) } : {}),
          input: 'null',
          output: null,
          historyPrunedAt: new Date().toISOString(),
          firstAvailableSequence: row.sequence,
        });
      if (!changed) return false;
      await trx('workflow_events').where({ executionId: row.id }).where('sequence', '<', row.sequence).del();
      await trx('workflow_commands').where({ executionId: row.id }).update({ payload: '{}' });
      await trx('workflow_steps')
        .where({ executionId: row.id })
        .update({ output: null, effectInput: null, mappedInput: null });
      await compactWorkflowOperationPayloads(trx, row.id);
      return true;
    });
    if (compacted) total++;
  }
  return total;
}
