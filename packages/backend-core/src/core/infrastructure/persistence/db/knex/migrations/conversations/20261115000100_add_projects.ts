import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('projects', (table) => {
    table.string('id').primary();
    table
      .string('userId')
      .notNullable()
      .references('id')
      .inTable('users')
      .onDelete('CASCADE');
    table.string('name', 120).notNullable();
    table
      .uuid('instructionsId')
      .nullable()
      .references('id')
      .inTable('instructions')
      .onDelete('SET NULL');
    table.integer('revision').notNullable().defaultTo(1);
    table.timestamp('createdAt').notNullable();
    table.timestamp('updatedAt').notNullable();
    table.index(['userId', 'name']);
  });
  await knex.schema.alterTable('conversations', (table) => {
    table
      .string('projectId')
      .nullable()
      .references('id')
      .inTable('projects')
      .onDelete('SET NULL');
    table.index(['userId', 'projectId', 'lastActivityAt']);
  });
  await knex.schema.alterTable('runs', (table) => {
    // Historical provenance survives project deletion.
    table.string('projectId').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('runs', (table) =>
    table.dropColumn('projectId'),
  );
  await knex.schema.alterTable('conversations', (table) => {
    table.dropIndex(['userId', 'projectId', 'lastActivityAt']);
    table.dropColumn('projectId');
  });
  await knex('instructions')
    .whereIn(
      'id',
      knex('projects').select('instructionsId').whereNotNull('instructionsId'),
    )
    .del();
  await knex.schema.dropTable('projects');
}
