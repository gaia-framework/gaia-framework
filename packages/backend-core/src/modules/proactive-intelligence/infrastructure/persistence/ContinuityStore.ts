import { followAllowed } from '../../domain/MailFollowUp.js';
import { observeSituations } from '../../application/continuity/Observations.js';
import type { Candidate } from '../../domain/Insight.js';
import { outcomes } from '../../domain/reliability/Policy.js';
import { observed } from '../../application/reliability/Behavior.js';
import type { Knex } from 'knex';
import { day, type Preferences, type Scope } from '../../domain/Insight.js';
import {
  emptyContinuity,
  retained,
  type Continuity,
  type ContinuityUpdate,
  type Signal,
} from '../../domain/continuity/Continuity.js';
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
async function latest(tx: Knex, userId: string): Promise<Continuity | undefined> {
  const state = await tx('insight_accounts').where({ userId }).first('continuity');
  return state?.continuity ? JSON.parse(state.continuity) : undefined;
}

// Runs under the worker's account lease. The current settings revision and
// the list of watched IDs were checked by sync before this write.
export async function recordMail(tx: Knex, account: Account) {
  const { mailFollowUps, mailBriefings } = account.continuity ?? {};
  if (!mailFollowUps && !mailBriefings) return;
  const current = await latest(tx, account.userId);
  if (!current) return;
  const before = JSON.stringify(current);
  if (mailFollowUps && current.mailFollowUps) current.mailFollowUps = mailFollowUps;
  if (mailBriefings && current.mailBriefings) current.mailBriefings = mailBriefings;
  if (before === JSON.stringify(current)) return;
  await tx('insight_accounts')
    .where({ userId: account.userId })
    .update({ continuity: JSON.stringify(current) });
}

export async function recordSituations(
  tx: Knex,
  a: Account,
  s: Scope,
  rows: Item[],
  inputs: Map<string, Candidate>,
  now: number,
) {
  if (!a.continuity?.goals.length || a.settings.shadow) return false;
  const c = await latest(tx, a.userId);
  if (!c || !observeSituations(c, a.settings, s, rows, inputs, now)) return false;
  await tx('insight_accounts')
    .where({ userId: a.userId })
    .update({ continuity: JSON.stringify(c) });
  return true;
}

async function mergeObservations(tx: Knex, a: Account, next: Continuity, p: Preferences) {
  if (!next.goals.length) return;
  // The worker writes under the same account lock without changing a user's
  // settings revision. Merge the latest observations before saving an edit.
  const current = await latest(tx, a.userId);
  const revoked =
    a.settings.sources.some((id) => !p.sources.includes(id)) ||
    a.settings.categories.some((k) => !p.categories.includes(k)) ||
    (a.continuity?.backgroundInvestigations && !next.backgroundInvestigations);
  for (const goal of next.goals) {
    const previous = current?.goals.find((g) => g.id === goal.id);
    const hidden = new Set(goal.links?.filter((l) => l.excluded).map((l) => l.fingerprint));
    const history = revoked ? undefined : previous?.observations?.filter((o) => !hidden.has(o.fingerprint));
    if (!p.reliability?.planning || !p.reliability.predictiveAlerts) {
      for (const entry of history ?? []) delete entry.window;
    }
    if (history?.length) goal.observations = history;
    else delete goal.observations;
  }
}

export async function persistChoices(
  tx: Knex.Transaction,
  a: Account,
  p: Preferences,
  now: number,
  update?: ContinuityUpdate,
) {
  if (!a.continuity && !update && !p.reliability?.learnOutcomes && !p.reliability?.learnBehavior) return;
  const { userId } = a;
  const next = retained(update?.next ?? a.continuity ?? emptyContinuity(), p);
  await mergeObservations(tx, a, next, p);
  if (a.continuity?.mailFollowUps || a.continuity?.mailBriefings || update?.mailChanged) {
    // Worker observations do not change the owner's preferences revision.
    // A concurrent user edit must preserve newer stopped/replied states.
    const current = await latest(tx, userId);
    const merge = <T extends { id: string; source: string }>(input: T[] = [], saved: T[] = []) =>
      (update?.mailChanged ? input : saved)
        .filter(row => followAllowed(p, row.source))
        .map(row => saved.find(other => other.id === row.id) ?? row);
    next.mailFollowUps = merge(next.mailFollowUps, current?.mailFollowUps);
    next.mailBriefings = merge(next.mailBriefings, current?.mailBriefings);
  }
  const row = () => tx(table).where({ userId });
  if (p.personalize !== a.settings.personalize) next.rankingSince = now;
  if (!p.reliability?.learnOutcomes || !p.personalize) await row().where('reason', 'like', 'outcome%').del();
  if (!p.reliability?.learnBehavior || !p.personalize) await row().where('reason', 'like', 'behavior%').del();
  if (!next.rememberFeedback)
    await row()
      .where({ ranked: true })
      .whereNot('reason', 'like', 'outcome%')
      .whereNot('reason', 'like', 'behavior%')
      .update({ ranked: false });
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
  if (action === 'read') return;
  const outcome =
    account.settings.reliability?.learnOutcomes && (action === 'fewer' || outcomes.some((o) => o === action));
  const { userId, id, assistantId, projectId, updatedAt: at } = row;
  const p = account.settings;
  const behavior = p.reliability?.learnBehavior ? observed(row, action, candidate) : undefined;
  const previous = () => tx(table).where({ userId, id });
  if (action === 'undo') {
    await previous().del();
    return;
  }
  if (['dismiss', 'resolve', 'snooze', 'investigate'].includes(action)) {
    // Never replace an explicit rating with an inferred preference. Repeating
    // the same action on one item cannot renew it indefinitely.
    const existing = await previous().first('reason');
    if (existing && (!existing.reason.startsWith('behavior_') || existing.reason === behavior)) return;
  }
  if (
    !p.personalize ||
    !p.enabled ||
    p.paused ||
    p.shadow ||
    candidate.historical ||
    (!outcome && !behavior && !['fewer', 'inaccurate', 'wrong_timing', 'resolve'].includes(action))
  )
    return;
  const source = candidate.evidence[0]?.source;
  const journal = !!c?.reviewBehavior && !!p.reflectOnFeedback && source === 'learned';
  const ranked = !!outcome || !!behavior || (!!c?.rememberFeedback && action !== 'resolve');
  if (!source || !p.sources.includes(source) || (!ranked && !journal)) return;
  await previous().del();
  await tx(table).insert({
    id,
    userId,
    projectId,
    assistantId,
    kind: candidate.kind,
    source,
    reason: behavior ?? (outcome ? 'outcome_' + action : action),
    at,
    ranked,
    journal,
    expires: at + (outcome || behavior ? 30 * day : action === 'wrong_timing' && !journal ? day : 7 * day),
  });
  const redundant = await tx(table)
    .where({ userId })
    .orderBy('at', 'desc')
    .orderBy('id')
    .offset(128)
    .limit(64)
    .pluck('id');
  if (redundant.length) await tx(table).where({ userId }).whereIn('id', redundant).del();
  return behavior;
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
  // A pair of observations is not a behavior pattern. Do not consume the
  // daily review window before a third distinct item can substantiate one.
  const patterns = await current()
    .groupBy('kind', 'reason')
    .select('kind', 'reason')
    .count<Array<{ reason: string; count: number | string }>>({ count: 'id' });
  const enough = patterns.some((row) => Number(row.count) >= (row.reason.startsWith('behavior_') ? 3 : 2));
  if (enough) await current().whereNull('reviewedAt').update({ reviewedAt: now });
}
