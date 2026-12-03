import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('microsoft_integration_accounts', table => {
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.string('providerAccountId').notNullable();
    table.string('tenantId').notNullable();
    table.string('localAccountId').notNullable();
    table.string('homeAccountId').notNullable();
    table.string('username').notNullable();
    table.string('displayName');
    table.string('accountKind').notNullable();
    table.text('enabledCapabilities').notNullable();
    table.text('grantedScopes').notNullable();
    table.text('encryptedCache').notNullable();
    table.string('preferredCalendarId', 2048);
    table.boolean('reconnectRequired').notNullable().defaultTo(false);
    table.integer('version').notNullable().defaultTo(0);
    table.integer('cacheVersion').notNullable().defaultTo(0);
    table.string('cacheLeaseOwner');
    table.bigInteger('cacheLeaseExpiresAt');
    table.primary(['userId', 'providerAccountId']);
  });
  await knex.schema.createTable('microsoft_integration_defaults', table => {
    table.string('userId').notNullable();
    table.string('service').notNullable();
    table.string('providerAccountId').notNullable();
    table.primary(['userId', 'service']);
    table.foreign(['userId', 'providerAccountId']).references(['userId', 'providerAccountId']).inTable('microsoft_integration_accounts').onDelete('CASCADE');
  });
  await knex.schema.createTable('microsoft_oauth_transactions', table => {
    table.string('txnId').primary();
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.string('status').notNullable();
    table.bigInteger('expiresAt').notNullable().index();
    table.string('providerAccountId');
    table.string('error');
  });
  await knex.schema.createTable('microsoft_integration_downloads', table => {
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
    table.foreign(['userId', 'providerAccountId']).references(['userId', 'providerAccountId']).inTable('microsoft_integration_accounts').onDelete('CASCADE');
  });
}

export async function down(knex: Knex): Promise<void> {
  for (const table of [
    'microsoft_integration_downloads',
    'microsoft_oauth_transactions',
    'microsoft_integration_defaults',
    'microsoft_integration_accounts'
  ]) await knex.schema.dropTableIfExists(table);
}
