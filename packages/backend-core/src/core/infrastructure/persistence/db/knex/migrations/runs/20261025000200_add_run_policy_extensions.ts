import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('run_execution_policy_revisions', table => {
    table.uuid('runId').primary().references('id').inTable('runs').onDelete('CASCADE');
    table.integer('revision').notNullable().defaultTo(0);
  });
  await db.schema.createTable('run_execution_policy_extensions', table => {
    table.uuid('runId').notNullable().references('id').inTable('runs').onDelete('CASCADE');
    table.string('userId').notNullable();
    table.string('idempotencyKey', 255).notNullable();
    table.json('request').notNullable();
    table.json('result').notNullable();
    table.timestamp('createdAt', { useTz: true }).notNullable();
    table.primary(['runId', 'idempotencyKey']);
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.dropTable('run_execution_policy_extensions');
  await db.schema.dropTable('run_execution_policy_revisions');
}
