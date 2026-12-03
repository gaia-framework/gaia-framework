import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('knowledge_documents', (table) => {
    table.uuid('id').primary();
    table.string('userId').notNullable().index();
    table.string('sourceName', 255).notNullable();
    table.string('contentType', 100).notNullable();
    table.integer('byteLength').notNullable();
    table.string('contentHash', 64).notNullable();
    table.text('location').notNullable();
    table.string('provider', 20).notNullable();
    table.string('status', 20).notNullable().index();
    table.string('errorCode', 80).nullable();
    table.text('extracted').nullable();
    table.uuid('leaseToken').nullable();
    table.bigInteger('leaseExpiresAt').nullable();
    table.bigInteger('createdAt').notNullable();
    table.bigInteger('updatedAt').notNullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('knowledge_documents');
}
