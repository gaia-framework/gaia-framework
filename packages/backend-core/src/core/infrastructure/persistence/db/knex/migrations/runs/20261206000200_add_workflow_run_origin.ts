import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('runs', (table) => {
    table.uuid('workflowRunId').nullable();
    table.string('workflowStepId', 128).nullable();
    table.string('workflowOperationId', 255).nullable();
    table.index(['workflowRunId', 'workflowStepId']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('runs', (table) => {
    table.dropIndex(['workflowRunId', 'workflowStepId']);
    table.dropColumns('workflowRunId', 'workflowStepId', 'workflowOperationId');
  });
}
