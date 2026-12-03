import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('user_authenticators', (table) => {
    table.string('id').primary();
    table.string('userId').notNullable();
    table.string('type').notNullable();
    table.string('provider').nullable();
    table.string('credentialId').nullable().unique();
    table.text('publicKey').nullable();
    table.integer('signCount').notNullable().defaultTo(0);
    table.text('transports').nullable();
    table.string('aaguid').nullable();
    table.string('nickname').nullable();
    table.boolean('backedUp').nullable();
    table.string('deviceType').nullable();
    table.text('secretEncrypted').nullable();
    table.timestamp('verifiedAt', { useTz: true }).nullable();
    table.string('totpAlgorithm').nullable();
    table.integer('totpDigits').nullable();
    table.integer('totpPeriodSeconds').nullable();
    table.timestamp('lastUsedAt', { useTz: true }).nullable();
    table.timestamp('revokedAt', { useTz: true }).nullable();
    table.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.index(['userId']);
    table.index(['userId', 'type']);
  });

  await knex.schema.alterTable('user_authenticators', (table) => {
    table.foreign('userId').references('id').inTable('users').onDelete('CASCADE');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('user_authenticators');
}