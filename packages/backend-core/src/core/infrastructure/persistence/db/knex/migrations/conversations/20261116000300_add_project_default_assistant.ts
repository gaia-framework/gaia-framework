import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.raw('ALTER TABLE ?? ADD COLUMN ?? varchar(255) REFERENCES ?? (??) ON DELETE SET NULL',
    ['projects', 'defaultAssistantId', 'assistants', 'id']);
}

export async function down(db: Knex): Promise<void> {
  await db.raw('ALTER TABLE ?? DROP COLUMN ??', ['projects', 'defaultAssistantId']);
}
