import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('federated_auth_challenges', table => {
    table.uuid('id').primary();
    table.string('provider', 32).notNullable();
    table.string('purpose', 48).notNullable();
    table.string('challengeHash', 64).notNullable().unique();
    table.string('nonceHash', 64).notNullable();
    table.string('clientId', 64).notNullable();
    table.string('userId').nullable().references('id').inTable('users').onDelete('CASCADE');
    table.uuid('sourceSessionId').nullable().references('id').inTable('auth_sessions').onDelete('CASCADE');
    table.string('authorizationTokenHash', 64).nullable();
    table.timestamp('expiresAt', { useTz: true }).notNullable();
    table.timestamp('consumedAt', { useTz: true }).nullable();
    table.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.index(['expiresAt', 'consumedAt'], 'federated_auth_challenges_active_idx');
    table.index(['userId', 'purpose'], 'federated_auth_challenges_user_purpose_idx');
    table.check("\"provider\" = 'google'", [], 'federated_auth_challenges_provider_check');
    table.check("\"purpose\" in ('login', 'identity_link', 'self_service_verification')", [], 'federated_auth_challenges_purpose_check');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('federated_auth_challenges');
}
