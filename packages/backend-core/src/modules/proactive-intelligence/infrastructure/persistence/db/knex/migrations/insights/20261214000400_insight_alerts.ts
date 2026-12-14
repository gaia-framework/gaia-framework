import type { Knex } from 'knex';

export async function up(db: Knex) {
  await db.schema.alterTable('insight_items', (t) => {
    t.text('alert');
  });
}

const pageSize = 200;

// An older worker checks seen, but cannot interpret acknowledgments or a pending task claim.
// Never synthesize a delivery timestamp or change a separately scheduled task.
async function suppressRepeats(db: Knex) {
  let after: string | undefined;
  for (;;) {
    const query = db('insight_items').whereNotNull('alert').orderBy('id').limit(pageSize);
    if (after) query.where('id', '>', after);
    const rows = await query.select('id', 'alert');
    if (!rows.length) break;
    const ids = rows
      .filter(({ alert }) => {
        const state = JSON.parse(alert);
        return state.acknowledged || state.attempts || state.task;
      })
      .map(({ id }) => id);
    if (ids.length) {
      await db('insight_items').whereIn('id', ids).update({ seen: true }).increment('revision', 1);
      await db('insight_deliveries').whereIn('itemId', ids).del();
    }
    after = rows.at(-1).id;
  }
}

interface Owner {
  userId: string;
  settings: string;
  grantedAt: string;
  revision: number;
  continuity: string | null;
}

// Re-enabling Insights or upgrading again must not silently restore an old standing grant.
async function revokePolicy(db: Knex, row: Owner) {
  const settings = JSON.parse(row.settings);
  const grants = JSON.parse(row.grantedAt);
  const continuity = row.continuity && JSON.parse(row.continuity);
  if (
    !settings.reliability &&
    !grants.autoReminders &&
    !continuity?.tuning &&
    !continuity?.dismissed &&
    !continuity?.briefingTopics
  )
    return;
  delete settings.reliability;
  delete grants.autoReminders;
  if (continuity) {
    delete continuity.tuning;
    delete continuity.briefingTopics;
    delete continuity.dismissed;
  }
  const revision = Number(row.revision) + 1;
  const changed = await db('insight_accounts')
    .where({ userId: row.userId, revision: row.revision })
    .update({
      revision,
      enabled: false,
      lease: null,
      leaseUntil: null,
      settings: JSON.stringify({ ...settings, paused: Boolean(settings.enabled), revision }),
      grantedAt: JSON.stringify(grants),
      continuity: continuity ? JSON.stringify(continuity) : null,
    });
  if (!changed) throw new Error('Insights settings changed during rollback.');
  await db('insight_deliveries').where({ userId: row.userId }).del();
}

export async function down(db: Knex) {
  await suppressRepeats(db);
  let after: string | undefined;
  for (;;) {
    const query = db<Owner>('insight_accounts').orderBy('userId').limit(pageSize);
    if (after) query.where('userId', '>', after);
    const rows = await query.select('userId', 'settings', 'grantedAt', 'revision', 'continuity');
    if (!rows.length) break;
    for (const row of rows) await revokePolicy(db, row);
    after = rows.at(-1)!.userId;
  }
  await db('insight_learning').where('reason', 'like', 'outcome%').del();
  await db('insight_learning').where('reason', 'like', 'behavior%').del();
  // SQLite table recreation would cascade-delete unrelated previews and action receipts.
  await db.raw('ALTER TABLE insight_items DROP COLUMN "alert"');
}
