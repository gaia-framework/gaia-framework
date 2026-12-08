import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workflow_steps', (fields) => fields.text('mappedInput').nullable());
  await knex.schema.alterTable('workflow_effect_operations', (fields) => {
    fields.text('reviewTarget').nullable();
    fields.string('decisionKey', 180).nullable();
    fields.string('decisionReceiptId', 36).nullable();
  });
  for (const table of ['workflows', 'workflow_versions']) {
    await knex.schema.alterTable(table, (fields) => fields.text('resourceBindings').nullable());
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workflow_effect_operations', (fields) =>
    fields.dropColumns('reviewTarget', 'decisionKey', 'decisionReceiptId'),
  );
  await knex.schema.alterTable('workflow_steps', (fields) => fields.dropColumn('mappedInput'));
  for (const table of ['workflow_versions', 'workflows']) {
    await knex.schema.alterTable(table, (fields) => fields.dropColumn('resourceBindings'));
  }
}
