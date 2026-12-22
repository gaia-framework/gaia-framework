import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('run_operation_batches', table => {
    table.uuid('id').primary();
    table.uuid('runId').notNullable().references('id').inTable('runs').onDelete('CASCADE');
    table.timestamp('createdAt').notNullable();
    table.json('diagnostics').notNullable();
    table.index(['runId', 'createdAt']);
  });

  await db.schema.createTable('run_feedback', table => {
    table.uuid('runId').primary().references('id').inTable('runs').onDelete('CASCADE');
    table.string('rating', 12).notNullable();
    table.string('reason', 24);
    table.timestamp('updatedAt').notNullable();
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.dropTable('run_feedback');
  await db.schema.dropTable('run_operation_batches');
}
