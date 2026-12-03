import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('users', table => {
    table.string('id').primary();
    table.string('email').unique().nullable();
    table.string('name').nullable();
    table.string('status').notNullable().defaultTo('pending');
    table.timestamp('deletionRequestedAt').nullable();
    table.timestamp('deletionScheduledForAt').nullable();
    table.timestamp('purgedAt').nullable();
    table.timestamp('createdAt').defaultTo(knex.fn.now());
    table.timestamp('updatedAt').defaultTo(knex.fn.now());
    table.string('role').notNullable().defaultTo('user');
    table.string('createdBy').nullable();
    table.string('type').notNullable().defaultTo('user');
    table.string('servicePurpose').nullable();
    table.integer('authSessionVersion').notNullable().defaultTo(0);
    table.check('"authSessionVersion" >= 0', [], 'users_authSessionVersion_nonnegative_check');
    table.index(['status', 'deletionScheduledForAt'], 'users_status_deletionScheduledForAt_idx');
    table.index(['type', 'servicePurpose'], 'users_type_servicePurpose_idx');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('users');
}
