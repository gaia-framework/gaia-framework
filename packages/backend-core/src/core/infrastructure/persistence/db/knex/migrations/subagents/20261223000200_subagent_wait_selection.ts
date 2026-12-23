import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('subagent_waits', table => {
    table.string('reason', 16).notNullable().defaultTo('tool_wait');
    table.string('matchMode', 8).notNullable().defaultTo('all');
    table.uuid('checkpointId').nullable();
  });
  await knex.schema.createTable('subagent_wait_selections', table => {
    table.uuid('parentRunId').notNullable().references('id').inTable('runs').onDelete('CASCADE');
    table.string('userId').notNullable();
    table.string('invocationId', 512).notNullable();
    table.string('requestHash', 64).notNullable();
    table.json('selection').notNullable();
    table.json('delivery').nullable();
    table.primary(['parentRunId', 'invocationId']);
  });
  await knex.schema.createTable('subagent_finalizations', table => {
    table.uuid('parentRunId').primary().references('id').inTable('runs').onDelete('CASCADE');
    table.string('userId').notNullable();
    table.integer('decisionRevision').nullable();
    table.text('decisionObservation').nullable();
    table.uuid('decisionCheckpointId').nullable();
    table.json('completion').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('subagent_finalizations');
  await knex.schema.dropTableIfExists('subagent_wait_selections');
  await knex.schema.alterTable('subagent_waits', table => {
    table.dropColumns('reason', 'matchMode', 'checkpointId');
  });
}
