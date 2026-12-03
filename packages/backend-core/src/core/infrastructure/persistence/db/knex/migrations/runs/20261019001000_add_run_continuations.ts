import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('run_continuations', table => {
    table.uuid('runId').primary().references('id').inTable('runs').onDelete('CASCADE');
    table.integer('revision').notNullable();
    table.json('state').notNullable();
    table.timestamp('updatedAt').notNullable();
  });

  await knex.schema.alterTable('run_approval_checkpoints', table => {
    table.boolean('durableExecution').notNullable().defaultTo(false);
    table.integer('consumedRounds').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('run_approval_checkpoints', table => {
    table.dropColumn('consumedRounds');
    table.dropColumn('durableExecution');
  });

  await knex.schema.dropTable('run_continuations');
}
