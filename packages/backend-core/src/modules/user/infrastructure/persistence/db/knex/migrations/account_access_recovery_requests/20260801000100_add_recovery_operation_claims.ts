import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('account_access_recovery_requests', table => {
    table.integer('stateVersion').notNullable().defaultTo(0);
    table.string('operationToken').nullable().index();
    table.timestamp('operationExpiresAt', { useTz: true }).nullable().index();
  });
  await knex.schema.createTable('account_access_recovery_effects', table => {
    table.string('id').primary();
    table.string('requestId').notNullable().references('id').inTable('account_access_recovery_requests').onDelete('CASCADE');
    table.string('kind').notNullable();
    table.json('context').notNullable();
    table.string('status').notNullable().defaultTo('pending');
    table.string('leaseToken').nullable();
    table.timestamp('leaseExpiresAt', { useTz: true }).nullable();
    table.integer('attempts').notNullable().defaultTo(0);
    table.timestamp('nextAttemptAt', { useTz: true }).notNullable();
    table.string('errorCode').nullable();
    table.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.index(['status', 'nextAttemptAt'], 'account_recovery_effects_claim_idx');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('account_access_recovery_effects');
  await knex.schema.alterTable('account_access_recovery_requests', table => {
    table.dropColumn('operationExpiresAt');
    table.dropColumn('operationToken');
    table.dropColumn('stateVersion');
  });
}
