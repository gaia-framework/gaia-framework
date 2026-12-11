import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('adaptive_identities', (table) => {
    table.uuid('id').primary();
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.string('assistantId').nullable().references('id').inTable('assistants').onDelete('CASCADE');
    table.string('identityKey').notNullable();
    table.string('mode', 8).notNullable();
    table.integer('revision').notNullable();
    table.bigInteger('enabledSince').notNullable();
    table.unique(['userId', 'identityKey']);
  });
  await db.schema.createTable('adaptive_sources', (table) => {
    table.uuid('messageId').primary().references('messageId').inTable('memory_sources').onDelete('CASCADE');
    table
      .uuid('identityId')
      .notNullable()
      .references('id')
      .inTable('adaptive_identities')
      .onDelete('CASCADE');
    table.integer('consentRevision').notNullable();
    table.bigInteger('dueAt').nullable();
    table.boolean('priority').notNullable().defaultTo(false);
    table.uuid('lease').nullable();
    table.integer('attempts').notNullable().defaultTo(0);
    table.index(['dueAt', 'messageId']);
  });
  await db.schema.createTable('adaptive_usage', (table) => {
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.integer('utcDay').notNullable();
    table.integer('requests').notNullable();
    table.primary(['userId', 'utcDay']);
  });
  await db.schema.createTable('adaptive_entries', (table) => {
    table.uuid('id').primary();
    table
      .uuid('messageId')
      .notNullable()
      .references('messageId')
      .inTable('adaptive_sources')
      .onDelete('CASCADE');
    table.string('kind', 20).notNullable();
    table.text('content').notNullable();
    table.text('evidence').notNullable();
    table.string('author', 12).notNullable();
    table.string('contentHash', 64).notNullable();
    table.integer('revision').notNullable();
    table.boolean('pinned').notNullable().defaultTo(false);
    table.boolean('retired').notNullable().defaultTo(false);
    table.bigInteger('recordedAt').notNullable();
    table.unique(['messageId', 'kind', 'contentHash']);
    table.index(['recordedAt', 'id']);
  });
  await db.schema.createTable('adaptive_entry_revisions', (table) => {
    table.uuid('entryId').notNullable().references('id').inTable('adaptive_entries').onDelete('CASCADE');
    table.integer('revision').notNullable();
    table.text('snapshot').notNullable();
    table.primary(['entryId', 'revision']);
  });
}

export async function down(db: Knex): Promise<void> {
  for (const name of [
    'adaptive_entry_revisions',
    'adaptive_entries',
    'adaptive_usage',
    'adaptive_sources',
    'adaptive_identities',
  ]) {
    await db.schema.dropTable(name);
  }
}
