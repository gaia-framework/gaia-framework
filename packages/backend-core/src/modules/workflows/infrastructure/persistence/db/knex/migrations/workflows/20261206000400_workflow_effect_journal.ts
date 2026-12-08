import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('workflow_effect_operations', (table) => {
    table.uuid('id').primary();
    table.uuid('executionId').notNullable().references('id').inTable('workflow_executions').onDelete('CASCADE');
    table.string('stepId', 128).notNullable();
    table.string('userId').notNullable();
    table.string('name', 255).notNullable();
    table.string('requestHash', 64).notNullable();
    table.string('commandHash', 64).notNullable();
    table.string('argsHash', 64).notNullable();
    table.text('argumentsPreview').notNullable();
    table.string('status', 24).notNullable();
    table.string('decidedBy').nullable();
    table.text('result').nullable();
    table.string('createdAt', 24).notNullable();
    table.string('updatedAt', 24).notNullable();
    table.index(['userId', 'executionId']);
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.dropTable('workflow_effect_operations');
}
