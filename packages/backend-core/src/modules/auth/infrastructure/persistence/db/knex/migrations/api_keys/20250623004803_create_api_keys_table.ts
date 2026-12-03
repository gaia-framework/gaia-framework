import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('api_keys', (table) => {
    table.uuid('id').primary();
    table.string('userId').notNullable();
    table.string('name').notNullable();
    table.string('hashedSecret').notNullable();
    table.string('createdBy').notNullable();
    table.timestamp('createdAt').notNullable();
    table.timestamp('lastUsedAt').nullable();
    table.timestamp('revokedAt').nullable();
    table.timestamp('updatedAt').notNullable();
    table.string('authorizationMode').notNullable().defaultTo('full');
    if (knex.client.config.client === 'pg') {
      table.jsonb('capabilities').notNullable().defaultTo('[]');
    } else {
      table.json('capabilities').notNullable().defaultTo('[]');
    }
    table.index(['authorizationMode', 'revokedAt'], 'api_keys_authorizationMode_revokedAt_idx');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('api_keys');
}
