import type { Knex } from 'knex';

/** A durable wake per board. A newer revision supersedes the outstanding one. */
export async function up(db: Knex): Promise<void> {
  await db.schema.alterTable('subagent_boards', table => {
    table.integer('dispatchRevision').nullable();
    table.index(['dispatchRevision', 'rootRunId'], 'team_dispatch_due');
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.alterTable('subagent_boards', table => {
    table.dropIndex(['dispatchRevision', 'rootRunId'], 'team_dispatch_due');
    table.dropColumn('dispatchRevision');
  });
}
