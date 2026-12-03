import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workspace_hosted_allocations', table => {
    table.enu('diskSku', ['StandardSSD_LRS', 'Premium_LRS']).notNullable().defaultTo('StandardSSD_LRS');
  });
}

export async function down(knex: Knex): Promise<void> {
  await withWorkspaceRollbackLock(knex, ['workspace_hosted_allocations'], async trx => {
    if (await trx('workspace_hosted_allocations').whereNot('diskSku', 'StandardSSD_LRS').first('assignmentId')) {
      throw new Error('Cannot remove the recorded DATA disk SKU while Premium SSD allocations are retained');
    }

    await trx.schema.alterTable('workspace_hosted_allocations', table => table.dropColumn('diskSku'));
  });
}
