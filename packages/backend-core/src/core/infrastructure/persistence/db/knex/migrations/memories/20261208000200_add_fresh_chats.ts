import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.alterTable('conversations', t => t.boolean('fresh').notNullable().defaultTo(false));
  await db.schema.createTable('memory_chat_defaults', t => {
    t.string('userId').primary().references('id').inTable('users').onDelete('CASCADE');
    t.boolean('fresh').notNullable();
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.dropTable('memory_chat_defaults');
  await db.schema.alterTable('conversations', t => t.dropColumn('fresh'));
}
