import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('assistants', table => {
    table.enu('voiceDelegationMode', ['client', 'responses']).nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('assistants', table => table.dropColumn('voiceDelegationMode'));
}
