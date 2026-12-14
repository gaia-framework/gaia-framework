import type { Knex } from 'knex';
import { day, type Preferences, type Scope } from '../../domain/Insight.js';
import { retained, type ContinuityUpdate, type Signal } from '../../domain/continuity/Continuity.js';
import type { Account, Item } from '../../application/Ports.js';
import type { FeedbackContext } from '../../application/FeedbackReflection.js';

const table = 'insight_learning';
export async function signals(db: Knex, userId: string): Promise<Signal[]> {
  const rows = await db(table).where({ userId }).orderBy('at', 'desc').limit(128);
  return rows.map((row) => ({
    ...row,
    ranked: Boolean(row.ranked),
    journal: Boolean(row.journal),
    at: Number(row.at),
    expires: Number(row.expires),
    reviewedAt: Number(row.reviewedAt) || undefined,
  }));
}
export async function persistChoices(
  tx: Knex.Transaction,
  a: Account,
  p: Preferences,
  now: number,
  update?: ContinuityUpdate,
) {
  if (!a.continuity && !update) return;
  const { userId } = a;
  const next = retained(update?.next ?? a.continuity!, p);
  const row = () => tx(table).where({ userId });
  if (p.personalize !== a.settings.personalize) next.rankingSince = now;
  if (!next.rememberFeedback) await row().where({ ranked: true }).update({ ranked: false });
  if (!next.reviewBehavior) await row().where({ journal: true }).update({ journal: false, reviewedAt: null });
  await row().where({ ranked: false, journal: false }).del();
  if (update?.reset) {
    const { id, ...scope } = update.reset;
    const query = row().where(scope);
    if (id) query.where({ id });
    await query.del();
  }
  await tx('insight_accounts')
    .where({ userId })
    .update({ continuity: p.enabled ? JSON.stringify(next) : null });
}
export async function rememberDecision(tx: Knex.Transaction, row: Item, context: FeedbackContext) {
  const { account, candidate, action } = context;
  const c = account.continuity;
  if (!c || action === 'read') return;
  const { userId, id, assistantId, projectId, updatedAt: at } = row;
  await tx(table).where({ userId, id }).del();
  const p = account.settings;
  if (
    !p.personalize ||
    !p.enabled ||
    p.paused ||
    p.shadow ||
    candidate.historical ||
    !['fewer', 'inaccurate', 'wrong_timing', 'resolve'].includes(action)
  )
    return;
  const source = candidate.evidence[0]?.source;
  const journal = c.reviewBehavior && !!p.reflectOnFeedback && source === 'learned';
  const ranked = c.rememberFeedback && action !== 'resolve';
  if (!source || !p.sources.includes(source) || (!ranked && !journal)) return;
  await tx(table).insert({
    id,
    userId,
    projectId,
    assistantId,
    kind: candidate.kind,
    source,
    reason: action,
    at,
    ranked,
    journal,
    expires: at + (action === 'wrong_timing' && !journal ? day : 7 * day),
  });
  const redundant = await tx(table)
    .where({ userId })
    .orderBy('at', 'desc')
    .orderBy('id')
    .offset(128)
    .limit(64)
    .pluck('id');
  if (redundant.length) await tx(table).where({ userId }).whereIn('id', redundant).del();
}
export async function reviewPatterns(tx: Knex.Transaction, a: Account, s: Scope, now: number) {
  const c = a.continuity;
  if (!c) return;
  const rows = () => tx(table).where({ userId: a.userId, ...s });
  await rows().where('expires', '<=', now).del();
  if (
    !c.reviewBehavior ||
    !a.settings.personalize ||
    !a.settings.reflectOnFeedback ||
    a.settings.shadow ||
    a.settings.paused
  )
    return;
  const current = () => rows().where({ source: 'learned', journal: true }).where('expires', '>', now);
  const last = await current().orderBy('reviewedAt', 'desc').whereNotNull('reviewedAt').first('reviewedAt');
  if (last && Number(last.reviewedAt) > now - day) return;
  const sample = await current().limit(2).pluck('id');
  if (sample.length >= 2) await current().whereNull('reviewedAt').update({ reviewedAt: now });
}
