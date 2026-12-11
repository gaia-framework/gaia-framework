import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('adaptive_run_claims', (table) => {
    table.uuid('runId').notNullable().references('id').inTable('runs').onDelete('CASCADE');
    // The receipt survives deletion of its source to invalidate paused Runs.
    table.uuid('entryId').notNullable();
    table.string('digest', 64).notNullable();
    table.boolean('profile').notNullable();
    table.integer('policyRevision').notNullable();
    table.primary(['runId', 'entryId', 'digest', 'profile', 'policyRevision']);
  });
}
export async function down(db: Knex): Promise<void> {
  await db.schema.dropTable('adaptive_run_claims');
}
