import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workspace_computer_preferences', table => {
    table.string('conversationId').references('id').inTable('conversations').onDelete('CASCADE');
  });
  await knex('workspace_computer_preferences').whereNot('scope', 'account')
    .whereExists(knex('conversations as c').select('c.id')
      .where('c.id', knex.ref('workspace_computer_preferences.scope'))
      .where('c.userId', knex.ref('workspace_computer_preferences.userId')))
    .update({ conversationId: knex.ref('scope') });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workspace_computer_preferences', table => table.dropColumn('conversationId'));
}
