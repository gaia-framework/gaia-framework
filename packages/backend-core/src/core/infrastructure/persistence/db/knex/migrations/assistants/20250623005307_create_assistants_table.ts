import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('assistants', (table) => {
    table.string('id').primary();
    table.string('name').notNullable();
    table.string('description').nullable();
    table.string('model').notNullable();
    table.string('externalId').nullable();
    table.timestamp('createdAt').defaultTo(knex.fn.now());
    table.string('createdBy').notNullable()
      .references('id')
      .inTable('users')
      .onDelete('CASCADE');
    table.index(['createdBy'], 'assistants_createdBy_idx');
    table.uuid('instructionsId').nullable()
      .references('id')
      .inTable('instructions')
      .onDelete('SET NULL');
    table.jsonb('tools').nullable(); // storing tools as JSON
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('assistants');
}
