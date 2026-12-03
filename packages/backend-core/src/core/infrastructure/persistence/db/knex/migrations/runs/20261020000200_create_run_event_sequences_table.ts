import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('run_event_sequences', table => {
    table.uuid('runId').primary().notNullable();
    table.integer('lastSequence').notNullable().defaultTo(0);
    table.foreign('runId').references('id').inTable('runs').onDelete('CASCADE');
  });

  const existingSequences = knex('run_events').select('runId', 'sequence')
    .unionAll(knex('run_recovery_projections').select('runId', 'latestSequence as sequence'));

  await knex('run_event_sequences').insert(
    knex.from(existingSequences.as('s'))
      .join('runs as r', 'r.id', 's.runId')
      .select('s.runId')
      .max({ lastSequence: 's.sequence' })
      .groupBy('s.runId'),
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('run_event_sequences');
}
