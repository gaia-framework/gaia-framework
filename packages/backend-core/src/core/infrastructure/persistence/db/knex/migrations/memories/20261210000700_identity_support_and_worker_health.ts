import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('adaptive_worker_health', (t) => {
    t.string('hostMode', 32).primary();
    t.bigInteger('lastSeenAt').notNullable();
  });
  await db.schema.createTable('adaptive_tendency_support', (t) => {
    t.uuid('tendencyId').notNullable().references('id').inTable('adaptive_entries').onDelete('CASCADE');
    t.integer('tendencyRevision').notNullable();
    t.uuid('supportId').notNullable().references('id').inTable('adaptive_entries').onDelete('CASCADE');
    t.integer('supportRevision').notNullable();
    t.primary(['tendencyId', 'supportId']);
    t.index(['supportId']);
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.dropTable('adaptive_tendency_support');
  await db.schema.dropTable('adaptive_worker_health');
}
