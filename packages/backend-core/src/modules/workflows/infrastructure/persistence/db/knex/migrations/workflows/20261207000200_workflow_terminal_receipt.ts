import type { Knex } from 'knex';

export async function up(db: Knex) {
  await db.schema.alterTable('workflow_executions', (table) => {
    table.text('terminalReceipt').nullable();
  });
}

export async function down(db: Knex) {
  await db.schema.alterTable('workflow_executions', (table) => {
    table.dropColumn('terminalReceipt');
  });
}
