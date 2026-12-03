import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workspace_machine_enrollments', table => {
    table.string('expectedArchitecture', 32).nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await withWorkspaceRollbackLock(knex, ['workspace_machine_enrollments'], async transaction => {
    if (await transaction('workspace_machine_enrollments').whereNotNull('expectedArchitecture').first('id')) {
      throw new Error('Cannot remove persisted machine enrollment architecture authority');
    }
    await transaction.schema.alterTable('workspace_machine_enrollments', table => table.dropColumn('expectedArchitecture'));
  });
}
