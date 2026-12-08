import type { Knex } from 'knex';

const subscriptions = 'github_webhook_subscriptions';
const owned = 'github_webhook_subscriptions_owned';

/** Bind the earliest preview subscriptions to their actual GAIA owners before enforcing cascading deletion. */
export async function up(db: Knex): Promise<void> {
  if (await db.schema.hasColumn(subscriptions, 'userId')) return;

  await db.schema.createTable(owned, (table) => {
    table.uuid('bindingId').primary().references('id').inTable('workflow_bindings').onDelete('CASCADE');
    table
      .string('sourceKey', 100)
      .notNullable()
      .references('sourceKey')
      .inTable('github_webhook_streams')
      .onDelete('CASCADE');
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.index(['sourceKey']);
  });
  const current = db(subscriptions + ' as s')
    .join('workflow_bindings as b', 'b.id', 's.bindingId')
    .select('s.bindingId', 's.sourceKey', 'b.userId')
    .where('b.kind', 'github_webhook')
    .where('b.status', 'active');
  const copy = current.toSQL();
  await db.raw('insert into ?? (??, ??, ??) ' + copy.sql, [
    owned,
    'bindingId',
    'sourceKey',
    'userId',
    ...copy.bindings,
  ]);
  await db.schema.dropTable(subscriptions);
  await db.schema.renameTable(owned, subscriptions);
}
// Ownership survives a code rollback. The original table migration owns removal.
export async function down(): Promise<void> {}
