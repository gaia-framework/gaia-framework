import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('github_webhook_streams', (t) => {
    t.string('sourceKey', 100).primary();
    t.bigInteger('sequence').notNullable().defaultTo(0);
  });
  await db.schema.createTable('github_webhook_subscriptions', (t) => {
    t.uuid('bindingId').primary();
    t.string('sourceKey', 100)
      .notNullable()
      .references('sourceKey')
      .inTable('github_webhook_streams')
      .onDelete('CASCADE');
    t.index(['sourceKey']);
  });
  await db.schema.createTable('github_webhook_facts', (t) => {
    t.string('sourceKey', 100)
      .notNullable()
      .references('sourceKey')
      .inTable('github_webhook_streams')
      .onDelete('CASCADE');
    t.bigInteger('sequence').notNullable();
    t.string('digest', 64).notNullable();
    t.text('payload').nullable();
    t.string('receivedAt', 24).notNullable();
    t.primary(['sourceKey', 'sequence']);
    t.unique(['sourceKey', 'digest']);
    t.index(['receivedAt']);
  });
}
export async function down(db: Knex): Promise<void> {
  await db.schema.dropTable('github_webhook_facts');
  await db.schema.dropTable('github_webhook_subscriptions');
  await db.schema.dropTable('github_webhook_streams');
}
