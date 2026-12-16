import type { Knex } from 'knex';

export async function up(db: Knex) {
  await db.schema.createTable('delegation_selections', (table) => {
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.string('device', 64).notNullable();
    table.primary(['userId', 'device']);
    table.bigInteger('sequence').notNullable();
    table.bigInteger('expires').notNullable().index();
    table.string('digest', 64);
    table.text('sealed');
  });
}

export async function down(db: Knex) {
  await db.schema.dropTableIfExists('delegation_selections');
}
