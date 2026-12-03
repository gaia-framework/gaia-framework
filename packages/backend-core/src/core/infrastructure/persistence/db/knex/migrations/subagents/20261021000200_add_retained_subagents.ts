import type { Knex } from 'knex';

/** Origin identity remains immutable; each FIFO assignment owns its current authority. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('subagents', table => {
    table.string('parentConversationId').nullable();
    table.index(['userId', 'parentConversationId', 'id']);
  });
  await knex.schema.alterTable('subagent_admissions', table => {
    table.uuid('parentRunId').nullable();
    table.uuid('rootRunId').nullable();
    table.json('configuration').nullable();
    table.index(['userId', 'parentRunId', 'state']);
  });
  await knex('subagents').update({ parentConversationId: knex('runs').select('conversationId')
    .whereRaw('?? = ??', ['runs.id', 'subagents.parentRunId']) });
  for (const column of ['parentRunId', 'rootRunId', 'configuration']) {
    await knex('subagent_admissions').update({ [column]: knex('subagents').select(column)
      .whereRaw('?? = ??', ['subagents.id', 'subagent_admissions.subagentId']) });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('subagent_admissions', table => {
    table.dropIndex(['userId', 'parentRunId', 'state']);
  });
  // Rebuilding these referenced tables inside SQLite's migration transaction
  // cascades observations and admissions. These columns support native drops.
  for (const column of ['parentRunId', 'rootRunId', 'configuration']) {
    await knex.raw('ALTER TABLE ?? DROP COLUMN ??', ['subagent_admissions', column]);
  }
  await knex.schema.alterTable('subagents', table => {
    table.dropIndex(['userId', 'parentConversationId', 'id']);
  });
  await knex.raw('ALTER TABLE ?? DROP COLUMN ??', ['subagents', 'parentConversationId']);
}
