import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('memories', (table) => {
    table.uuid('id').primary();
    table.text('content').notNullable();
    table.string('contentHash', 64).notNullable();
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.timestamp('createdAt').defaultTo(knex.fn.now());
    table.timestamp('updatedAt').defaultTo(knex.fn.now());
    table.unique(['id', 'userId'], { indexName: 'memories_id_user_unique' });
    table.unique(['userId', 'contentHash'], { indexName: 'memories_user_content_hash_unique' });
  });

  await knex.raw(`
    CREATE INDEX "memories_user_recency_idx"
    ON "memories" ("userId", "updatedAt" DESC, "createdAt" DESC, "id" ASC)
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('memories');
}
