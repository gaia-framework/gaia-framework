import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workspace_runs', table => {
    table.boolean('durable').notNullable().defaultTo(false);
    table.integer('generation').notNullable().defaultTo(0);
    table.string('storageId');
    table.string('stateStorageId');
    table.string('renewalTokenHash', 64);
    table.string('lifecycleLeaseOwner');
    table.timestamp('lifecycleLeaseExpiresAt');
    table.timestamp('lastActivityAt');
    table.boolean('gui').notNullable().defaultTo(false);
    table.string('vncHostPort');
    table.index(['durable', 'status'], 'workspace_runs_durable_status_idx');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workspace_runs', table => {
    table.dropIndex(['durable', 'status'], 'workspace_runs_durable_status_idx');
    table.dropColumns('durable', 'generation', 'storageId', 'stateStorageId',
      'renewalTokenHash', 'lifecycleLeaseOwner', 'lifecycleLeaseExpiresAt', 'lastActivityAt', 'gui', 'vncHostPort');
  });
}
