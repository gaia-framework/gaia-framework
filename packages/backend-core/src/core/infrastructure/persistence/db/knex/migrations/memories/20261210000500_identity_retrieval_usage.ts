import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('adaptive_run_usage', (t) => {
    t.uuid('runId').primary().references('id').inTable('runs').onDelete('CASCADE');
    t.integer('reads').notNullable().defaultTo(0);
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.dropTable('adaptive_run_usage');
}
