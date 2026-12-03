import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === 'pg';

  await knex.schema.createTable('account_access_recovery_requests', (table) => {
    table.string('id').primary();
    table.string('userId').notNullable();
    table.string('email').notNullable();
    table.string('recoveryType').notNullable();
    table.boolean('requiresAdminApproval').notNullable().defaultTo(false);
    table.specificType('requestedIp', isPostgres ? 'inet' : 'varchar(255)').nullable();
    table.text('requestedUserAgent').nullable();
    table.timestamp('availableAt', { useTz: true }).notNullable();
    table.timestamp('expiresAt', { useTz: true }).notNullable();
    table.timestamp('emailVerifiedAt', { useTz: true }).nullable();
    table.timestamp('approvedAt', { useTz: true }).nullable();
    table.string('approvedByUserId').nullable();
    table.timestamp('rejectedAt', { useTz: true }).nullable();
    table.string('rejectedByUserId').nullable();
    table.text('rejectionReason').nullable();
    table.timestamp('canceledAt', { useTz: true }).nullable();
    table.string('canceledByUserId').nullable();
    table.timestamp('lockedAt', { useTz: true }).nullable();
    table.timestamp('lockedUntil', { useTz: true }).nullable();
    table.string('lockReason').nullable();
    table.timestamp('completedAt', { useTz: true }).nullable();
    table.specificType('completedByIp', isPostgres ? 'inet' : 'varchar(255)').nullable();
    table.text('completedUserAgent').nullable();
    table.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.index(['userId'], 'account_access_recovery_requests_userId_idx');
    table.index(['email'], 'account_access_recovery_requests_email_idx');
    table.index(['expiresAt'], 'account_access_recovery_requests_expiresAt_idx');
    table.index(['lockedUntil'], 'account_access_recovery_requests_lockedUntil_idx');
    table.index(['requiresAdminApproval', 'approvedAt'], 'account_access_recovery_requests_admin_idx');
  });

  await knex.schema.alterTable('account_access_recovery_requests', (table) => {
    table.foreign('userId').references('id').inTable('users').onDelete('CASCADE');
    table.foreign('approvedByUserId').references('id').inTable('users').onDelete('SET NULL');
    table.foreign('rejectedByUserId').references('id').inTable('users').onDelete('SET NULL');
    table.foreign('canceledByUserId').references('id').inTable('users').onDelete('SET NULL');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('account_access_recovery_requests');
}