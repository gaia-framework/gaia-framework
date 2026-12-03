import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workspace_runs', table => {
    table.boolean('poolStoragePrepared').notNullable().defaultTo(false);
  });
  await knex.schema.createTable('workspace_pool_admissions', table => {
    table.increments('ticket');
    table.uuid('workspaceId').notNullable().unique().references('id').inTable('workspace_runs').onDelete('RESTRICT');
    table.string('poolId', 64).notNullable();
    table.string('userId').notNullable();
    table.integer('generation').notNullable();
    table.enu('state', ['waiting', 'admitted']).notNullable();
    table.index(['poolId', 'state', 'ticket'], 'workspace_pool_fifo');
    table.index(['poolId', 'state', 'userId'], 'workspace_pool_owner');
  });
}

export async function down(knex: Knex): Promise<void> {
  await withWorkspaceRollbackLock(knex, ['workspace_computers', 'workspace_pool_admissions', 'workspace_runs'], async trx => {
    if (await trx('workspace_pool_admissions').first('workspaceId') ||
        await trx('workspace_runs').where({ runnerProvider: 'kubernetes' }).whereNot({ status: 'deleted' }).first('id') ||
        await trx('workspace_computers').whereNot({ status: 'deleted' })
          .whereRaw("placement->>'provider' = ?", ['kubernetes']).first('id')) {
      throw new Error('Retire pooled workspaces and delete their pool-backed Computers before downgrading workspace admission');
    }

    await trx.schema.dropTable('workspace_pool_admissions');
    await trx.schema.alterTable('workspace_runs', table => table.dropColumn('poolStoragePrepared'));
  });
}
