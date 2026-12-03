import type { Knex } from 'knex';

const OWNER_BOOTSTRAP_ID = 'primary';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('owner_bootstrap', table => {
    table.string('id').primary();
    table.string('initialOwnerUserId').nullable();
    table.timestamp('completedAt', { useTz: true }).nullable();
    table.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.foreign('initialOwnerUserId').references('id').inTable('users').onDelete('SET NULL');
    table.check('?? = ?', ['id', OWNER_BOOTSTRAP_ID], 'owner_bootstrap_singleton_check');
    table.check(
      '?? IS NULL OR ?? IS NOT NULL',
      ['initialOwnerUserId', 'completedAt'],
      'owner_bootstrap_owner_requires_completion_check',
    );
  });

  await knex('owner_bootstrap').insert({ id: OWNER_BOOTSTRAP_ID });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('owner_bootstrap');
}
