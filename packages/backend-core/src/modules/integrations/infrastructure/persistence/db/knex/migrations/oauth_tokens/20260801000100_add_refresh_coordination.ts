import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('oauth_tokens', table => {
    table.integer('credentialVersion').notNullable().defaultTo(0);
    table.string('refreshLeaseToken').nullable().index();
    table.timestamp('refreshLeaseExpiresAt', { useTz: true }).nullable().index();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('oauth_tokens', table => {
    table.dropColumn('refreshLeaseExpiresAt');
    table.dropColumn('refreshLeaseToken');
    table.dropColumn('credentialVersion');
  });
}
