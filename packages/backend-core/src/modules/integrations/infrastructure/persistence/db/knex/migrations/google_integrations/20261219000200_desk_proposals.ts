import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('integration_desk', table => {
    table.string('proposalKey', 64).nullable();
    table.unique(['userId', 'proposalKey']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('integration_desk', table => {
    table.dropUnique(['userId', 'proposalKey']);
    table.dropColumn('proposalKey');
  });
}
