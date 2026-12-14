import type { Knex } from 'knex';

export async function up(db: Knex) {
  await db.schema.createTable('insight_reports', (table) => {
    table.uuid('itemId').notNullable().references('id').inTable('insight_items').onDelete('CASCADE');
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.primary(['userId', 'itemId']);
    table.uuid('grantId').notNullable();
    table.string('digest', 64).notNullable();
    table.integer('epoch').notNullable();
    table.integer('revision').notNullable();
    table.string('version', 32).notNullable();
    table.bigInteger('expires').notNullable();
    table.integer('uses').notNullable();
    table.bigInteger('prepared');
    table.text('plan');
  });
  await db.schema.alterTable('insight_initiative_receipts', (table) => table.string('dispatchHash', 64));
}

export async function down(db: Knex) {
  await db.schema.alterTable('insight_initiative_receipts', (table) => table.dropColumn('dispatchHash'));
  await db.schema.dropTableIfExists('insight_reports');
}
