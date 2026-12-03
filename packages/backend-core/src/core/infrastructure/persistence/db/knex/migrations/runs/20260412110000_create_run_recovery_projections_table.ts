import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('run_recovery_projections', (table) => {
    table.uuid('runId').primary().notNullable();
    table.uuid('conversationId').notNullable();
    table.string('status').notNullable();
    table.string('statusDetail').nullable();
    table.integer('latestSequence').notNullable().defaultTo(0);
    table.uuid('partialMessageId').nullable();
    if (knex.client.config.client === 'pg') {
      table.jsonb('partialContentItems').notNullable().defaultTo('[]');
    } else {
      table.json('partialContentItems').notNullable().defaultTo('[]');
    }
    table.uuid('resultMessageId').nullable();
    table.text('errorMessage').nullable();
    table.timestamp('terminalAt').nullable();
    table.timestamp('createdAt').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt').notNullable().defaultTo(knex.fn.now());

    table
      .foreign('runId')
      .references('id')
      .inTable('runs')
      .onDelete('CASCADE');

    table.index(['status', 'terminalAt'], 'run_recovery_projections_status_terminal_idx');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('run_recovery_projections');
}