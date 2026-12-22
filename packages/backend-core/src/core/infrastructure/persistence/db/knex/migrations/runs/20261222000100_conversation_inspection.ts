import type { Knex } from 'knex';

// Never infer the original model or configuration from today's deployment.
export async function up(db: Knex): Promise<void> {
  await db.schema.alterTable('run_execution_snapshots', table => {
    table.json('inspectionVersions').nullable();
  });

  await db.schema.alterTable('subagent_usage_reservations', table => {
    table.text('requestModel').nullable();
  });

  await db.schema.alterTable('runs', table => {
    table.index(['conversationId', 'userId', 'createdAt', 'id'], 'runs_inspection_page_idx');
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.alterTable('runs', table => {
    table.dropIndex([], 'runs_inspection_page_idx');
  });

  // Native DROP COLUMN avoids rebuilding SQLite tables with cascading children.
  await db.raw('ALTER TABLE ?? DROP COLUMN ??', ['subagent_usage_reservations', 'requestModel']);
  await db.raw('ALTER TABLE ?? DROP COLUMN ??', ['run_execution_snapshots', 'inspectionVersions']);
}
