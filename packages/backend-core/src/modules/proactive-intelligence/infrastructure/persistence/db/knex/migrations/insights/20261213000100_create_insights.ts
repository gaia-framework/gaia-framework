import type { Knex } from 'knex';

function owner(t: Knex.CreateTableBuilder) {
  return t.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
}

export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('insight_accounts', (t) => {
    owner(t).primary();
    t.text('settings').notNullable();
    t.text('zoneHistory').notNullable().defaultTo('[]');
    t.text('grantedAt').notNullable();
    t.integer('revision').notNullable();
    t.bigInteger('since').notNullable();
    t.bigInteger('due').notNullable().index();
    t.bigInteger('requested').notNullable();
    t.uuid('lease');
    t.bigInteger('leaseUntil');
    t.boolean('enabled').notNullable();
    t.boolean('failed').defaultTo(false);
  });
  // Store only opaque fingerprints. Materialize evidence through authorized source reads.
  await db.schema.createTable('insight_items', (t) => {
    t.uuid('id').primary();
    owner(t);
    t.string('projectId');
    t.string('assistantId');
    t.string('fingerprint', 64).notNullable();
    t.string('digest', 64).notNullable();
    t.integer('revision').notNullable();
    t.string('state', 20).notNullable();
    t.boolean('seen').notNullable();
    t.bigInteger('createdAt').notNullable();
    t.bigInteger('updatedAt').notNullable();
    t.bigInteger('expires').notNullable();
    t.bigInteger('snooze');
    t.bigInteger('notified');
    t.string('response', 32);
    t.unique(['userId', 'fingerprint']);
    t.index(['userId', 'projectId', 'assistantId']);
  });
  await db.schema.createTable('insight_intents', (t) => {
    t.uuid('id').primary();
    owner(t);
    t.uuid('itemId').notNullable().references('id').inTable('insight_items').onDelete('CASCADE');
    t.integer('revision').notNullable();
    t.integer('epoch').notNullable();
    t.string('action', 64).notNullable();
    t.bigInteger('expires').notNullable().index();
    t.boolean('used').notNullable();
  });
  await db.schema.createTable('insight_reservations', (t) => {
    owner(t);
    t.string('effect', 128).notNullable();
    t.string('bucket', 64).notNullable();
    t.bigInteger('at').notNullable();
    t.primary(['userId', 'effect']);
    t.index(['userId', 'bucket', 'at']);
  });
  await db.schema.createTable('insight_deliveries', (t) => {
    t.uuid('id').primary();
    owner(t);
    t.uuid('itemId').notNullable().references('id').inTable('insight_items').onDelete('CASCADE');
    t.integer('revision').notNullable();
    t.integer('epoch').notNullable();
    t.boolean('briefing').notNullable();
    t.bigInteger('created').notNullable();
    t.unique(['userId', 'itemId', 'revision', 'epoch']);
  });
  await db.schema.createTable('insight_health', (t) => {
    t.string('name').primary();
    t.bigInteger('heartbeat').notNullable();
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.dropTableIfExists('insight_deliveries');
  for (const name of ['health', 'reservations', 'intents', 'items', 'accounts'])
    await db.schema.dropTableIfExists('insight_' + name);
}
