import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('totp_recovery_codes', (table) => {
    table.string('id').primary();
    table.string('userId').notNullable();
    table.text('codeHash').notNullable();
    table.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('usedAt', { useTz: true }).nullable();
    table.timestamp('revokedAt', { useTz: true }).nullable();

    table.index(['userId']);
  });

  await knex.schema.alterTable('totp_recovery_codes', (table) => {
    table.foreign('userId').references('id').inTable('users').onDelete('CASCADE');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('totp_recovery_codes');
}