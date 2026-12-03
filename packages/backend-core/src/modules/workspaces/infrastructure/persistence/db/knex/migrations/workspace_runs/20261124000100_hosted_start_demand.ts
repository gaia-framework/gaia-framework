import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';
import { hostedStartId } from '../../../../../../domain/models/HostedComputerAllocation.js';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('workspace_hosted_start_runs', table => {
    table.uuid('operationId').notNullable().references('id').inTable('workspace_computer_operations').onDelete('CASCADE');
    // Retain the demand marker even when the requesting Run has been removed.
    table.uuid('runId').notNullable();
    table.primary(['operationId', 'runId']);
  });
  if (knex.client.config.client !== 'pg') return;
  // Earlier hosted previews kept a deferred start after the last Run cancelled at quota.
  // Reconstruct only a terminal, recorded workspace request with no other live owner demand.
  const waiting = await knex('workspace_computer_operations as o').join('workspace_computers as c', 'c.id', 'o.computerId')
    .where({ 'o.action': 'start', 'o.status': 'pending', 'c.status': 'starting' }).whereNotNull('c.hostedCapacityLimit')
    .select('o.id', 'o.computerId', 'o.userId', 'o.expectedRevision');
  for (const operation of waiting) {
    if (operation.id !== hostedStartId(operation.computerId, operation.expectedRevision - 1)) continue;
    const live = await knex('runs').where({ userId: operation.userId }).whereIn('status', ['queued', 'running']).first('id');
    if (live) continue;
    const request = await knex('run_execution_snapshots as s').join('runs as r', 'r.id', 's.runId')
      .join('run_approval_checkpoints as k', 'k.runId', 'r.id').where('r.userId', operation.userId)
      .where('r.status', 'cancelled').whereRaw("s.payload->>'computerId' = ?", [operation.computerId])
      .whereRaw(`exists (select 1 from jsonb_array_elements(k."toolCalls"::jsonb) call where call->>'toolName' in ('workspace_run_start','workspace_gui_run_start'))`)
      .first('s.runId');
    if (request) await knex('workspace_hosted_start_runs').insert({ operationId: operation.id, runId: request.runId });
  }
}

export async function down(knex: Knex): Promise<void> {
  await withWorkspaceRollbackLock(knex, ['workspace_computer_operations', 'workspace_hosted_start_runs'], async trx => {
    const pending = await trx('workspace_hosted_start_runs as d').join('workspace_computer_operations as o', 'd.operationId', 'o.id')
      .where('o.status', 'pending').first('d.operationId');
    if (pending) throw new Error('Settle pending hosted starts before rollback');

    await trx.schema.dropTable('workspace_hosted_start_runs');
  });
}
