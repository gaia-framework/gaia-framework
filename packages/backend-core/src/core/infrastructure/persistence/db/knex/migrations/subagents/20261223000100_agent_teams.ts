import type { Knex } from 'knex';

/** The bounded graph is one aggregate. Events and retry receipts are independently indexed. */
export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('subagent_boards', table => {
    table.uuid('rootRunId').primary().references('id').inTable('runs').onDelete('CASCADE');
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.string('status').notNullable();
    table.integer('revision').notNullable();
    table.integer('wakeRevision').nullable();
    table.integer('seenRevision').notNullable().defaultTo(0);
    table.text('data').notNullable();
    table.index(['status', 'rootRunId']);
  });

  // Keep the recovery scan independent of the size of plans and historical attempts.
  await createPendingAssignments(db);

  await db.schema.createTable('subagent_board_events', table => {
    table.uuid('rootRunId').references('rootRunId').inTable('subagent_boards').onDelete('CASCADE');
    table.integer('sequence').notNullable();
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.text('data').notNullable();
    table.primary(['rootRunId', 'sequence']);
  });

  await db.schema.createTable('subagent_presets', table => {
    table.string('id').primary();
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE').index();
    table.integer('revision').notNullable();
    table.text('data').notNullable();
  });

  await db.schema.createTable('subagent_board_commands', table => {
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.string('scope').notNullable();
    table.string('key').notNullable();
    table.string('hash').notNullable();
    table.uuid('rootRunId').nullable().references('id').inTable('runs').onDelete('CASCADE');
    table.text('response').notNullable();
    table.primary(['userId', 'scope', 'key']);
  });
}

export async function createPendingAssignments(db: Knex): Promise<void> {
  await db.schema.createTable('subagent_board_pending', table => {
    table.uuid('childRunId').primary().references('id').inTable('runs').onDelete('CASCADE');
    table.uuid('rootRunId').notNullable().references('rootRunId').inTable('subagent_boards').onDelete('CASCADE').index();
  });
}

export async function down(db: Knex): Promise<void> {
  for (const name of ['subagent_board_pending', 'subagent_board_commands', 'subagent_presets', 'subagent_board_events', 'subagent_boards']) {
    await db.schema.dropTableIfExists(name);
  }
}
