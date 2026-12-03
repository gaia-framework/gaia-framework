import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('run_context_media', table => {
    table.uuid('runId').notNullable().references('id').inTable('runs').onDelete('CASCADE');
    table.string('id', 64).notNullable();
    table.text('record').notNullable();
    table.primary(['runId', 'id']);
  });
}

export async function down(db: Knex): Promise<void> {
  if (await db('run_context_media').first('id')) throw new Error('Retained Run media must be preserved before rolling back its archive.');

  await db.schema.dropTableIfExists('run_context_media');
}
