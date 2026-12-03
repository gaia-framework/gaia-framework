import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('subagent_scheduler', table => {
    table.integer('id').primary();
    table.bigInteger('revision').notNullable().defaultTo(0);
  });
  await knex('subagent_scheduler').insert({ id: 1, revision: 0 });

  await knex.schema.createTable('subagent_user_scheduling', table => {
    table.string('userId').primary().references('id').inTable('users').onDelete('CASCADE');
    table.bigInteger('lastServed').notNullable();
  });

  await knex.schema.alterTable('subagent_admissions', table => {
    table.index(['state', 'userId'], 'subagent_admissions_capacity_idx');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('subagent_admissions', table => {
    table.dropIndex(['state', 'userId'], 'subagent_admissions_capacity_idx');
  });
  await knex.schema.dropTable('subagent_user_scheduling');
  await knex.schema.dropTable('subagent_scheduler');
}
