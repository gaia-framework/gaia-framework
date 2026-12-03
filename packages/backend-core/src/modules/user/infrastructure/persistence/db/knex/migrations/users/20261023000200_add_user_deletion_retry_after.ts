import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('users', table => {
    table.timestamp('deletionRetryAfter').nullable();
    table.index(['status', 'deletionRetryAfter'], 'users_status_deletionRetryAfter_idx');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('users', table => {
    table.dropIndex(['status', 'deletionRetryAfter'], 'users_status_deletionRetryAfter_idx');
    table.dropColumn('deletionRetryAfter');
  });
}
