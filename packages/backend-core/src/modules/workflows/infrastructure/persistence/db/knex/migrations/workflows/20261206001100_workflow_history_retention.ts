import type { Knex } from 'knex';
export async function up(db: Knex) {
  await db.schema.alterTable('workflow_executions', (t) => {
    t.string('historyPrunedAt', 24).nullable();
    t.integer('firstAvailableSequence').notNullable().defaultTo(1);
    t.index(['historyPrunedAt', 'status', 'updatedAt']);
  });
}
export async function down(db: Knex) {
  await db.schema.alterTable('workflow_executions', (t) => {
    t.dropIndex(['historyPrunedAt', 'status', 'updatedAt']);
    t.dropColumns('historyPrunedAt', 'firstAvailableSequence');
  });
}
