import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.alterTable('workflow_temporal_starts', (table) => {
    table.uuid('admissionNonce').nullable();
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.alterTable('workflow_temporal_starts', (table) => {
    table.dropColumn('admissionNonce');
  });
}
