import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.alterTable('workflow_bindings', (table) => {
    table.string('creationKey', 200);
    table.string('creationHash', 64);
    table.unique(['userId', 'workflowId', 'creationKey']);
  });
  await db.schema.alterTable('workflow_temporal_starts', (table) => {
    table.string('inspectAt', 24);
    table.index(['inspectAt']);
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.alterTable('workflow_temporal_starts', (table) => {
    table.dropIndex(['inspectAt']);
    table.dropColumn('inspectAt');
  });
  await db.schema.alterTable('workflow_bindings', (table) => {
    table.dropUnique(['userId', 'workflowId', 'creationKey']);
    table.dropColumns('creationKey', 'creationHash');
  });
}
