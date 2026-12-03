import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('integration_external_operations', table => {
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.string('operationKey', 256).notNullable();
    table.string('provider').notNullable();
    table.string('providerAccountId').notNullable();
    table.string('operation').notNullable();
    table.string('digest').notNullable();
    table.string('status').notNullable();
    table.text('result');
    table.timestamp('createdAt').notNullable().defaultTo(knex.fn.now());
    table.primary(['userId', 'operationKey']);
  });

  await knex.schema.createTable('integration_preferred_calendars', table => {
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.string('provider').notNullable();
    table.string('providerAccountId').notNullable();
    table.string('calendarId', 2048).notNullable();
    table.primary(['userId', 'provider', 'providerAccountId']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('integration_preferred_calendars');
  await knex.schema.dropTableIfExists('integration_external_operations');
}
