import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workspace_machine_operations', table => {
    table.uuid('lifecycleLeaseOwner').nullable();
    table.integer('lifecycleLeaseGeneration').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await withWorkspaceRollbackLock(knex, ['workspace_machine_operations'], async transaction => {
    if (await transaction('workspace_machine_operations').whereNotNull('lifecycleLeaseOwner').orWhereNotNull('lifecycleLeaseGeneration').first('id')) {
      throw new Error('Cannot remove persisted machine lifecycle lease authority');
    }
    await transaction.schema.alterTable('workspace_machine_operations', table => {
      table.dropColumn('lifecycleLeaseOwner');
      table.dropColumn('lifecycleLeaseGeneration');
    });
  });
}
