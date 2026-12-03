import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('google_integration_accounts', table => {
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.string('providerAccountId').notNullable();
    table.text('enabledCapabilities').notNullable();
    table.integer('version').notNullable().defaultTo(0);
    table.boolean('revocationPending').notNullable().defaultTo(false);
    table.primary(['userId', 'providerAccountId']);
  });
  await knex.schema.createTable('google_integration_defaults', table => {
    table.string('userId').notNullable();
    table.string('service').notNullable();
    table.string('providerAccountId').notNullable();
    table.primary(['userId', 'service']);
    table.foreign(['userId', 'providerAccountId']).references(['userId', 'providerAccountId']).inTable('google_integration_accounts').onDelete('CASCADE');
  });
  await knex.schema.createTable('google_oauth_transactions', table => {
    table.string('txnId').primary();
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.string('status').notNullable();
    table.bigInteger('expiresAt').notNullable().index();
    table.string('providerAccountId');
    table.string('error');
  });
  await knex.schema.createTable('google_integration_downloads', table => {
    table.string('id').primary();
    table.string('userId').notNullable();
    table.string('providerAccountId').notNullable();
    table.string('service').notNullable();
    table.text('resource').notNullable();
    table.string('name').notNullable();
    table.string('mimeType').notNullable();
    table.integer('size').notNullable();
    table.string('sha256').notNullable();
    table.bigInteger('expiresAt').notNullable().index();
    table.foreign(['userId', 'providerAccountId']).references(['userId', 'providerAccountId']).inTable('google_integration_accounts').onDelete('CASCADE');
  });
  await knex.schema.createTable('google_send_operations', table => {
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.string('operationKey').notNullable();
    table.string('digest').notNullable();
    table.string('status').notNullable();
    table.text('result');
    table.timestamp('createdAt').notNullable().defaultTo(knex.fn.now());
    table.primary(['userId', 'operationKey']);
  });
}

export async function down(knex: Knex): Promise<void> {
  for (const table of [
    'google_send_operations',
    'google_integration_downloads',
    'google_oauth_transactions',
    'google_integration_defaults',
    'google_integration_accounts'
  ]) {
    await knex.schema.dropTableIfExists(table);
  }
}
