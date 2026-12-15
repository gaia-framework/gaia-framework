import type { Knex } from 'knex';

export async function up(db: Knex) {
  await db.schema.alterTable('insight_initiative_receipts', (t) => {
    t.string('effectFingerprint', 64);
  });
  await db.schema.alterTable('insight_intents', (t) => {
    t.string('remindAt', 32);
  });
}

export async function down(db: Knex) {
  // Older schedulers do not understand personal holds. Require an explicit
  // resume after rollback, and never reinterpret a timed preview as "in an hour".
  await db('insight_intents').whereNotNull('remindAt').where({ used: false }).delete();
  let after: string | undefined;
  for (;;) {
    const query = db('insight_accounts').where({ enabled: true }).orderBy('userId').limit(200);
    if (after) query.where('userId', '>', after);
    const rows = await query.select('userId', 'settings', 'revision');
    if (!rows.length) break;
    for (const row of rows) {
      const p = JSON.parse(row.settings);
      if (!p.shadow && !p.respectAvailability && !(Date.parse(p.focusUntil) > Date.now())) continue;
      const revision = Number(row.revision) + 1;
      await db('insight_accounts')
        .where({ userId: row.userId, revision: row.revision })
        .update({
          enabled: false,
          lease: null,
          leaseUntil: null,
          revision,
          settings: JSON.stringify({ ...p, paused: true, revision }),
        });
    }
    after = rows.at(-1).userId;
  }
  // Knex's SQLite table rebuild would cascade-delete unrelated action bindings.
  await db.raw('ALTER TABLE insight_initiative_receipts DROP COLUMN "effectFingerprint"');
  await db.raw('ALTER TABLE insight_intents DROP COLUMN "remindAt"');
}
