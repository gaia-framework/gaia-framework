import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('voice_task_dispatches', table => {
    table.string('delegationId').primary().references('id').inTable('voice_delegations').onDelete('CASCADE');
    table.string('state').notNullable().defaultTo('pending');
    table.string('leaseToken').nullable();
    table.bigInteger('leaseExpiresAt').notNullable().defaultTo(0);
    table.bigInteger('nextAttemptAt').notNullable().defaultTo(0);
    table.integer('attempts').notNullable().defaultTo(0);
    table.string('lastErrorCode').nullable();
    table.index(['state', 'nextAttemptAt', 'leaseExpiresAt']);
  });

  const pending = await knex('voice_delegations').where({ status: 'claimed' }).select('id');

  for (const row of pending)
    await knex('voice_task_dispatches').insert({ delegationId: row.id });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('voice_task_dispatches');
}
