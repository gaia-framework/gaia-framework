import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

// Separate from v1 NET-free readiness. No activation, reservation or release rule is changed.
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workspace_machine_connections', table => {
    table.json('closedCapacityReport').nullable();
    table.timestamp('closedCapacityObservedAt').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await withWorkspaceRollbackLock(knex, ['workspace_machine_connections'], async transaction => {
    if (await transaction('workspace_machine_connections').whereNotNull('closedCapacityReport')
      .orWhereNotNull('closedCapacityObservedAt').first('connectionId')) throw new Error('Cannot remove retained closed capacity observations');
    await transaction.schema.alterTable('workspace_machine_connections', table => {
      table.dropColumn('closedCapacityObservedAt');
      table.dropColumn('closedCapacityReport');
    });
  });
}
