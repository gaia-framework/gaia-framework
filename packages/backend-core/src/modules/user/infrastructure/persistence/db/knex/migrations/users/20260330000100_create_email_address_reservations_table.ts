import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('email_address_reservations', table => {
    table.uuid('id').primary();
    table.string('user_id').notNullable();
    table.string('purpose').notNullable();
    table.string('email').notNullable();
    table.string('previous_email').nullable();
    table.integer('expected_user_state_version').notNullable();
    table.uuid('initiating_session_id').nullable();
    table.string('token_hash', 64).notNullable().unique();
    table.integer('resend_count').notNullable().defaultTo(0);
    table.timestamp('resend_available_at').notNullable();
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());
    table.timestamp('expires_at').notNullable();
    table.string('status').notNullable().defaultTo('pending');
    table.timestamp('consumed_at').nullable();
    table.timestamp('cancelled_at').nullable();

    table.foreign('user_id').references('id').inTable('users').onDelete('CASCADE');
    table.foreign('initiating_session_id').references('id').inTable('auth_sessions').onDelete('SET NULL');
    table.index(['user_id', 'purpose', 'status'], 'email_reservation_user_purpose_idx');
    table.check("purpose in ('registration', 'email_sign_in', 'account_email_change')", [], 'email_reservation_purpose_check');
    table.check("status in ('pending', 'confirmed', 'expired', 'cancelled')", [], 'email_reservation_status_check');
    table.check('expected_user_state_version >= 0', [], 'email_reservation_user_version_check');
    table.check('resend_count >= 0', [], 'email_reservation_resend_count_check');
  });

  await knex.raw(
    "CREATE UNIQUE INDEX email_reservation_active_email_unique ON email_address_reservations (email) WHERE status = 'pending'",
  );
  await knex.raw(
    "CREATE UNIQUE INDEX email_reservation_active_user_purpose_unique ON email_address_reservations (user_id, purpose) WHERE status = 'pending'",
  );

  await knex.schema.createTable('account_email_change_notifications', table => {
    table.uuid('id').primary();
    table.uuid('reservation_id').notNullable();
    table.string('user_id').notNullable();
    table.string('recipient_kind').notNullable();
    table.string('email').notNullable();
    table.string('user_name').nullable();
    table.string('status').notNullable().defaultTo('pending');
    table.integer('attempt_count').notNullable().defaultTo(0);
    table.timestamp('next_attempt_at').notNullable();
    table.uuid('lease_id').nullable();
    table.timestamp('lease_expires_at').nullable();
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());
    table.timestamp('sent_at').nullable();
    table.text('last_failure_code').nullable();
    table.foreign('reservation_id').references('id').inTable('email_address_reservations').onDelete('CASCADE');
    table.foreign('user_id').references('id').inTable('users').onDelete('CASCADE');
    table.unique(['reservation_id', 'recipient_kind']);
    table.index(['status', 'next_attempt_at'], 'account_email_notification_ready_idx');
    table.check("recipient_kind in ('old_email', 'new_email')", [], 'account_email_notification_recipient_check');
    table.check("status in ('pending', 'processing', 'sent', 'failed')", [], 'account_email_notification_status_check');
    table.check('attempt_count >= 0', [], 'account_email_notification_attempt_count_check');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('account_email_change_notifications');
  await knex.schema.dropTableIfExists('email_address_reservations');
}
