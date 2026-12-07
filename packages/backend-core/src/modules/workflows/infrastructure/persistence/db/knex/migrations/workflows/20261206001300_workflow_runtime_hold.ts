import type { Knex } from 'knex';

/** Some preview installations first ran the graph migration before runtime holds shipped. */
export async function up(db: Knex): Promise<void> {
  if (!(await db.schema.hasColumn('workflow_executions', 'runtimeHold'))) {
    await db.schema.alterTable('workflow_executions', (table) =>
      table.boolean('runtimeHold').notNullable().defaultTo(false),
    );
  }
}
export async function down(db: Knex): Promise<void> {
  if (await db.schema.hasColumn('workflow_executions', 'runtimeHold')) {
    await db.schema.alterTable('workflow_executions', (table) => table.dropColumn('runtimeHold'));
  }
}
