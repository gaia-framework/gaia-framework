import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('workflow_bindings', (table) => {
    table.uuid('id').primary();
    table.uuid('workflowId').notNullable().references('id').inTable('workflows').onDelete('CASCADE');
    table.string('userId').notNullable();
    table.integer('version').notNullable();
    table.integer('generation').notNullable();
    table.string('status', 20).notNullable();
    table.string('kind', 24).notNullable();
    table.text('source').notNullable();
    table.text('mapping').notNullable();
    table.string('runtimeProfile').notNullable();
    table.bigInteger('cursor').notNullable().defaultTo(0);
    table.string('readyAt', 24).nullable();
    table.string('createdAt', 24).notNullable();
    table.string('updatedAt', 24).notNullable();
    table.string('lastError', 128).nullable();
    table.index(['status', 'readyAt']);
    table.index(['userId', 'workflowId']);
  });
  await db.schema.createTable('workflow_temporal_starts', (table) => {
    table.uuid('executionId').primary().references('id').inTable('workflow_executions').onDelete('CASCADE');
    table.string('attemptedAt', 24).notNullable();
    table.uuid('runId').nullable();
    table.integer('notifiedSequence').notNullable();
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.dropTable('workflow_temporal_starts');
  await db.schema.dropTable('workflow_bindings');
}
