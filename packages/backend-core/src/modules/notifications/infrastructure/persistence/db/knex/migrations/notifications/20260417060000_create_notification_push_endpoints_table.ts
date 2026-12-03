import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('notification_push_endpoints', (table) => {
    table.string('id').primary();
    table.string('userId').notNullable();
    table.string('provider').notNullable();
    table.string('deviceType').notNullable();
    table.string('deviceId').notNullable();
    table.text('address').notNullable();
    table.text('subscription').notNullable();
    table.text('userAgent').nullable();
    table.text('metadata').nullable();
    table.string('status').notNullable().defaultTo('active');
    table.integer('failureCount').notNullable().defaultTo(0);
    table.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('lastSeenAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('lastDeliveredAt', { useTz: true }).nullable();
    table.timestamp('lastFailureAt', { useTz: true }).nullable();
    table.text('lastFailureReason').nullable();

    table.unique(['userId', 'provider', 'deviceId'], 'notification_push_endpoints_user_provider_device_idx');
    table.index(['userId', 'status'], 'notification_push_endpoints_user_status_idx');
    table.foreign('userId').references('id').inTable('users').onDelete('CASCADE');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('notification_push_endpoints');
}