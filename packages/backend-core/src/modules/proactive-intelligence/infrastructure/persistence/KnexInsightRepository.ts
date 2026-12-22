import { KnexAlerts, parseAlert, requireAwake, restoredAlert } from './KnexAlerts.js';
import { currentUsage, ordinaryCount } from './InterruptionBudget.js';
import { sent, type Receipt, type Dispatch } from '../../application/reliability/Alerts.js';
import { feedbackReflection, type FeedbackContext } from '../../application/FeedbackReflection.js';
import {
  recordMail,
  recordSituations,
  signals,
  persistChoices,
  rememberDecision,
  reviewPatterns,
} from './ContinuityStore.js';
import { emptyContinuity, type ContinuityUpdate } from '../../domain/continuity/Continuity.js';
import type { FeedbackReflection } from '../../../../core/infrastructure/persistence/repositories/identity/RecordFeedbackReflection.js';
import { KnexInsightReview } from './KnexInsightReview.js';
import { indexDecision, recordRevision, revokeDecisions } from './DecisionIndex.js';
import type { ChangeReason } from '../../application/Review.js';
import type { Candidate } from '../../domain/Insight.js';
import { KnexOperations } from './KnexOperations.js';
import { trackZone } from '../../domain/CommitmentDate.js';
import type { Knex } from 'knex';
import { day, defaults, type Preferences, type Scope } from '../../domain/Insight.js';
import type {
  Account,
  ChannelChanges,
  Item,
  Preview,
  Repository,
  ReservationKeys,
} from '../../application/Ports.js';

const users = 'insight_accounts',
  items = 'insight_items',
  intents = 'insight_intents',
  usage = 'insight_reservations';
const heartbeatKey = { name: 'scheduler' };

function fromDb(row: Item): Item {
  return {
    ...row,
    alert: parseAlert(row.alert as unknown as string),
    seen: Boolean(row.seen),
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
    expires: Number(row.expires),
    snooze: row.snooze === null ? null : Number(row.snooze),
    notified: row.notified === null ? null : Number(row.notified),
  };
}

async function insertReservations(tx: Knex, userId: string, effects: string[], bucket: string, at: number) {
  const entries = effects.map((effect) => ({ userId, effect, bucket, at }));
  if (entries.length === 1) {
    const inserted = await tx(usage)
      .insert(entries)
      .onConflict(['userId', 'effect'])
      .ignore()
      .returning('effect');
    return inserted.length === 1;
  }

  // Check every key under the owner lock. Ignoring individual conflicts on a
  // multi-row insert could consume a slot for an operation that cannot start.
  if (await tx(usage).where({ userId }).whereIn('effect', effects).first('effect')) return false;
  await tx(usage).insert(entries);
  return true;
}

export class KnexInsightRepository implements Repository {
  readonly alerts: KnexAlerts;
  readonly operations: KnexOperations;
  readonly review: KnexInsightReview;
  constructor(
    private readonly db: Knex,
    readonly changed?: (userId: string, reason: ChangeReason) => Promise<void>,
    private readonly reflect?: (tx: Knex.Transaction, event: FeedbackReflection) => Promise<void>,
    private readonly channelWriter?: (
      tx: Knex.Transaction,
      userId: string,
      patch: ChannelChanges,
    ) => Promise<void>,
  ) {
    this.alerts = new KnexAlerts(db, reflect);
    this.review = new KnexInsightReview(db);
    this.operations = new KnexOperations(db);
  }
  async account(userId: string): Promise<Account> {
    const row = await this.db(users).where({ userId }).first();
    if (!row) return { userId, settings: defaults(), since: 0, revision: 0, due: 0 };
    return {
      userId,
      settings: { ...defaults(), ...JSON.parse(row.settings) },
      ...(row.continuity && {
        continuity: JSON.parse(row.continuity),
        signals: await signals(this.db, userId),
      }),
      imports: row.enabled ? await this.operations.grants(userId) : [],
      since: Number(row.since),
      revision: row.revision,
      due: Number(row.due),
      zoneHistory: JSON.parse(row.zoneHistory),
      grantedAt: JSON.parse(row.grantedAt),
    };
  }
  private async writeChannels(tx: Knex.Transaction, userId: string, patch: ChannelChanges) {
    if (patch.push === undefined && patch.toast === undefined) return;
    if (!this.channelWriter) throw new Error('No Insights channel writer is configured');
    await this.channelWriter(tx, userId, patch);
  }
  private async lockSituationItem(
    tx: Knex.Transaction,
    { userId, revision }: Account,
    expected: NonNullable<ContinuityUpdate['expectedItem']>,
    now: number,
  ) {
    // Take the same locks in the same order as sync and feedback. An item can
    // change while an approval is open without advancing the settings revision.
    if (!(await tx(users).where({ userId, revision, enabled: true }).forUpdate().first('userId')))
      return false;
    return Boolean(
      await tx(items)
        .where({ userId, ...expected })
        .where('expires', '>', now)
        .forUpdate()
        .first('id'),
    );
  }
  async save(
    a: Account,
    p: Preferences,
    now: number,
    channels?: ChannelChanges,
    continuity?: ContinuityUpdate,
  ) {
    return this.db.transaction(async (tx) => {
      const { userId } = a;
      if (continuity?.expectedItem && !(await this.lockSituationItem(tx, a, continuity.expectedItem, now)))
        return false;
      const changed = a.settings.enabled !== p.enabled;
      const grants = Object.fromEntries(p.sources.map((s) => [s, changed ? now : (a.grantedAt?.[s] ?? now)]));
      if (p.clarifyDates && !p.shadow && !p.paused) grants.clarifyDates = a.grantedAt?.clarifyDates ?? now;
      if (p.reflectOnFeedback && !p.shadow && !p.paused)
        grants.reflectOnFeedback = a.grantedAt?.reflectOnFeedback ?? now;
      if (p.reliability?.autoReminders && !p.shadow && !p.paused)
        grants.autoReminders = a.grantedAt?.autoReminders ?? now;
      const update = {
        settings: JSON.stringify(p),
        ...(!a.revision &&
          (p.reliability?.learnOutcomes || p.reliability?.learnBehavior) && {
            continuity: JSON.stringify(emptyContinuity()),
          }),
        revision: p.revision,
        enabled: p.enabled && !p.paused,
        grantedAt: JSON.stringify(grants),
        zoneHistory: JSON.stringify(p.enabled ? trackZone(a.zoneHistory ?? [], p.timeZone, now) : []),
        since: changed ? now : a.since,
        due: now,
        requested: now,
        lease: null,
        leaseUntil: null,
      };
      if (!a.revision) {
        const inserted = await tx(users)
          .insert({ userId, ...update })
          .onConflict('userId')
          .ignore()
          .returning('userId');
        if (!inserted.length) return false;
        if (channels) await this.writeChannels(tx, userId, channels);
        return true;
      }
      const ok = await tx(users).where({ userId, revision: a.revision }).update(update);
      if (!ok) return false;
      await persistChoices(tx, a, p, now, continuity);
      if (channels) await this.writeChannels(tx, userId, channels);
      await revokeDecisions(tx, a, p);
      await this.operations.invalidate(tx, userId, p);
      await tx(intents).where({ userId }).del();
      await tx('insight_deliveries').where({ userId }).del();
      if (!p.enabled) {
        await tx(items).where({ userId }).del();
        await tx(usage)
          .where({ userId })
          .whereNot('bucket', 'like', 'model:%')
          .whereNot('bucket', 'like', 'alert:%')
          .del();
      }
      return true;
    });
  }
  async request(userId: string, now: number) {
    await this.db(users).where({ userId, enabled: true }).update({ due: now, requested: now });
  }
  async due(now: number): Promise<string[]> {
    return this.db(users)
      .where('due', '<=', now)
      .where({ enabled: true })
      .where((q) => q.whereNull('lease').orWhere('leaseUntil', '<=', now))
      .orderBy('due')
      .limit(16)
      .pluck('userId');
  }
  async claim(userId: string, token: string, now: number) {
    return Boolean(
      await this.db(users)
        .where({ userId, enabled: true })
        .where('due', '<=', now)
        .where((q) => q.whereNull('lease').orWhere('leaseUntil', '<=', now))
        .update({ lease: token, leaseUntil: now + 120000 }),
    );
  }

  async mailLease(
    { userId, revision }: Account, token: string, now: number,
  ): Promise<Pick<Account, 'settings' | 'continuity'> | undefined> {
    const row = await this.db(users)
      .where({ userId, revision, lease: token, enabled: true })
      .where('leaseUntil', '>', now)
      .first('settings', 'continuity');
    if (!row?.continuity) return undefined;

    return {
      settings: { ...defaults(), ...JSON.parse(row.settings) },
      continuity: JSON.parse(row.continuity),
    };
  }

  async release(userId: string, token: string, next: number, started: number, failed: boolean) {
    await this.db(users)
      .where({ userId, lease: token })
      .update({
        due: this.db.raw('CASE WHEN ?? > ? THEN ?? ELSE ? END', ['requested', started, 'requested', next]),
        lease: null,
        leaseUntil: null,
        failed,
      });
  }
  async heartbeat(now: number) {
    await this.db('insight_health')
      .insert({ ...heartbeatKey, heartbeat: now })
      .onConflict('name')
      .merge();
  }
  async health(userId: string) {
    const row = await this.db('insight_health').where(heartbeatKey).first();
    const account = await this.db(users).where({ userId, enabled: true }).first();
    return {
      heartbeat: row ? Number(row.heartbeat) : null,
      due: account ? Number(account.due) : null,
      failed: Boolean(account?.failed),
    };
  }
  async item(userId: string, id: string) {
    const row = await this.db(items).where({ userId, id }).first();
    return row ? fromDb(row) : undefined;
  }
  async items(userId: string, scope: Scope): Promise<Item[]> {
    const rows = await this.db(items)
      .where({ userId, projectId: scope.projectId, assistantId: scope.assistantId })
      .orderBy('createdAt', 'desc')
      .orderBy('id');
    return rows.map(fromDb);
  }
  async clearedDigests(userId: string, digests: string[]) {
    const cleared = new Set<string>();
    const prefix = 'cleared:';
    // Match sync's suppression rule in bounded batches, including on SQLite.
    for (let i = 0; i < digests.length; i += 400) {
      const effects: string[] = await this.db(usage)
        .where({ userId })
        .whereIn(
          'effect',
          digests.slice(i, i + 400).map((value) => prefix + value),
        )
        .pluck('effect');
      for (const effect of effects) cleared.add(effect.slice(prefix.length));
    }
    return cleared;
  }

  private stateAfterUpdate(previous: Item, now: number) {
    if (previous.state !== 'withdrawn' && previous.state !== 'expired') return previous.state;
    return Number(previous.snooze) > now ? 'snoozed' : 'active';
  }

  async sync(
    account: Account,
    scope: Scope,
    rows: Item[],
    now: number,
    token: string,
    inputs?: Map<string, Candidate>,
  ) {
    let updated = false;
    let withdrawn = 0;
    const result = await this.db.transaction(async (tx) => {
      const { userId, revision } = account;
      const locked = await tx(users)
        .where({ userId, revision, lease: token, enabled: true })
        .where('leaseUntil', '>', now)
        .update({ failed: false });
      if (!locked) return false;
      if (!scope.projectId && !scope.assistantId) await recordMail(tx, account);
      await reviewPatterns(tx, account, scope, now);
      for (const row of rows) {
        const previous = await tx(items).where({ userId, fingerprint: row.fingerprint }).forUpdate().first();
        if (
          !previous &&
          (await tx(usage)
            .where({ userId, effect: 'cleared:' + row.digest })
            .first())
        )
          continue;
        const input = inputs?.get(row.digest);
        const deadline = input?.confirmedDueAt;
        const initial = deadline ? JSON.stringify({ deadline }) : null;
        if (!previous) {
          await tx(items).insert({ ...row, alert: initial });
          await indexDecision(tx, row, inputs?.get(row.digest));
          updated = true;
        } else if (previous.digest === row.digest && previous.state !== 'withdrawn') {
          // Goal candidates expire a day after their latest verification. Renew
          // that window only on a fresh successful check, without replaying the
          // alert, moving the review cursor or fabricating a new revision.
          if (
            input?.key.startsWith('goal:') &&
            Number(previous.expires) <= now + day / 2 &&
            row.expires > now &&
            row.expires > Number(previous.expires)
          ) {
            await tx(items)
              .where({ id: previous.id, revision: previous.revision })
              .update({
                expires: row.expires,
                state: this.stateAfterUpdate(previous, now),
              });
            if (Number(previous.expires) <= now) updated = true;
          }
        } else {
          updated = true;
          await indexDecision(tx, row, inputs?.get(row.digest), previous);
          const last = parseAlert(previous.alert);
          const moved = !!deadline && !!last.deadline && last.deadline !== deadline;
          const preserveDeadline = deadline && last.deadline === deadline;
          const retained = previous.state === 'withdrawn' ? restoredAlert(last) : previous.alert;
          const muted = ['resolved', 'dismissed'].includes(previous.state);
          const milestoneChanged =
            !muted && previous.digest !== row.digest && inputs?.get(row.digest)?.key.startsWith('goal:');
          await tx(items)
            .where({ id: previous.id, revision: previous.revision })
            .update({
              revision: previous.revision + 1,
              digest: row.digest,
              expires: row.expires,
              updatedAt: now,
              state: this.stateAfterUpdate(previous, now),
              alert: preserveDeadline ? retained : initial,
              reviewedDigest: null,
              seen: !(milestoneChanged || moved) && (muted || Boolean(previous.seen)),
              ...((milestoneChanged || moved) && { notified: null }),
            });
        }
      }
      if (inputs && (await recordSituations(tx, account, scope, rows, inputs, now))) updated = true;
      withdrawn = await tx(items)
        .where({ userId, ...scope })
        .whereIn('state', ['active', 'snoozed'])
        .whereNotIn(
          'fingerprint',
          rows.map((row) => row.fingerprint),
        )
        .update({ state: 'withdrawn', updatedAt: now, revision: tx.raw('?? + 1', ['revision']) });
      return true;
    });
    if (result && !account.settings.shadow && (updated || withdrawn))
      await this.changed?.(account.userId, withdrawn ? 'withdrawal' : 'items');
    return result;
  }
  async feedback(row: Item, previousRevision: number, context?: FeedbackContext) {
    return this.db.transaction(async (tx) => {
      if (
        context &&
        !(await tx(users)
          .where({ userId: row.userId, revision: context.account.revision, enabled: true })
          .forUpdate()
          .first('userId'))
      )
        return false;
      const changed = await tx(items)
        .where({ id: row.id, userId: row.userId, revision: previousRevision })
        .update({
          state: row.state,
          revision: row.revision,
          seen: row.seen,
          response: row.response,
          snooze: row.snooze,
          updatedAt: row.updatedAt,
        });
      if (changed)
        await recordRevision(
          tx,
          row.id,
          row.revision,
          row.updatedAt,
          row.response ?? (row.seen ? 'read' : 'undo'),
        );
      const recorded = changed && context ? await rememberDecision(tx, row, context) : undefined;
      if (changed && context && this.reflect) {
        const event = feedbackReflection(row, context, recorded);
        if (event) await this.reflect(tx, event);
      }
      return !!changed;
    });
  }
  async investigated(account: Account, row: Item, candidate: Candidate, now: number) {
    const { userId, revision } = account;
    await this.db.transaction(async (tx) => {
      if (!(await tx(users).where({ userId, revision, enabled: true }).forUpdate().first('userId'))) return;
      const current = await tx(items)
        .where({ userId, id: row.id, revision: row.revision, digest: row.digest })
        .modify(requireAwake, now)
        .where('expires', '>', now)
        .forUpdate()
        .first('id');
      if (!current) return;
      const updated = { ...row, updatedAt: now };
      const context = { account, candidate, action: 'investigate' as const };
      const recorded = await rememberDecision(tx, updated, context);
      const event = feedbackReflection(updated, context, recorded);
      if (event && this.reflect) await this.reflect(tx, event);
    });
  }
  async clear(userId: string, now = Date.now()) {
    return this.db.transaction(async (tx) => {
      const history = await tx(items)
        .where({ userId })
        .whereIn('state', ['dismissed', 'resolved', 'withdrawn', 'expired'])
        .select('id', 'digest', 'expires');
      // Retain an opaque duplicate-suppression key, never the owner's ranking feedback.
      for (const record of history) {
        if (Number(record.expires) > now)
          await tx(usage)
            .insert({ userId, effect: 'cleared:' + record.digest, bucket: 'cleared', at: now })
            .onConflict(['userId', 'effect'])
            .ignore();
        await tx(items).where({ userId, id: record.id }).del();
      }
      return history.length;
    });
  }
  async preview(input: Preview) {
    await this.db(intents).insert(input);
  }
  async intent(userId: string, id: string) {
    return this.db(intents).where({ userId, id }).first();
  }
  async consume(p: Preview, now: number) {
    return Boolean(
      await this.db(intents)
        .where({ id: p.id, userId: p.userId, used: false })
        .where('expires', '>', now)
        .update({ used: true }),
    );
  }
  async reserve(
    userId: string,
    epoch: number,
    key: ReservationKeys,
    bucket: string,
    limit: number,
    now: number,
    gap: number,
    routineLimit?: number,
  ) {
    const effects = typeof key === 'string' ? [key] : [...key];
    if (!effects.length || effects.length > limit || new Set(effects).size !== effects.length) return false;
    return this.db.transaction(async (tx) => {
      // Serialize reservations per owner before reading the shared daily allowance.
      const lock = await tx(users)
        .where({ userId, revision: epoch, enabled: true })
        .update({ revision: epoch });
      if (!lock) return false;
      // Retain only the opaque reservation for the rolling cap. A timezone change,
      // DST or an opt-out and re-enable cannot reset the physical request budget.
      const rows = await currentUsage(tx, userId, bucket, now).orderBy('at', 'desc').limit(limit);
      if (rows.length + effects.length > limit || (rows.length && now - Number(rows[0].at) < gap))
        return false;
      if (routineLimit !== undefined && ordinaryCount(rows) + effects.length > routineLimit) return false;
      return insertReservations(tx, userId, effects, bucket, now);
    });
  }
  async delivery(
    account: Account,
    item: Item,
    briefing: boolean,
    date: string,
    id: string,
    limit: number,
    now: number,
    plan?: Dispatch,
  ) {
    const { userId, revision: epoch } = account;
    const binding = { userId, itemId: item.id, revision: item.revision, epoch };
    return this.db.transaction(async (tx) => {
      const locked = await tx(users)
        .where({ userId, revision: epoch, enabled: true })
        .update({ revision: epoch });
      if (!locked) return;
      const current = await tx(items)
        .where({ id: item.id, userId, revision: item.revision })
        .where('expires', '>', now)
        .first();
      if (
        !current ||
        (current.notified !== null && (!plan?.repeat || Number(current.notified) !== item.notified)) ||
        parseAlert(current.alert).acknowledged ||
        (!plan?.overrideRead &&
          (current.seen || (account.continuity?.smartCatchUp && current.reviewedDigest === current.digest)))
      )
        return;
      const key = briefing ? 'digest:' + date : (plan?.key ?? 'alert:' + item.id);
      const bucket = 'alert:' + date + (plan && plan.routineLimit === undefined ? ':priority' : '');
      const pending = await tx('insight_deliveries').where(binding).first();
      if (pending) {
        // A briefing is eligible only during its original 15-minute window.
        // An individual notification can recover while its evidence remains current.
        if (Boolean(pending.briefing) !== briefing || (briefing && now - Number(pending.created) >= 900000))
          return;
        const resumed = await renewReservation(tx, userId, key, bucket, now, plan?.limit ?? limit, plan);
        return resumed ? String(pending.id) : undefined;
      }
      const reserved = await new KnexInsightRepository(tx).reserve(
        userId,
        epoch,
        key,
        bucket,
        plan?.limit ?? limit,
        now,
        plan?.gap ?? 3600000,
        plan?.routineLimit,
      );
      if (!reserved) return;
      await tx('insight_deliveries').insert({ id, ...binding, briefing, created: now });
      const state = parseAlert(current.alert);
      await tx(items)
        .where({ userId, id: item.id })
        .update({
          alert: JSON.stringify({
            ...state,
            notificationId: briefing && item.projectId === null ? undefined : id,
            receivedAt: undefined,
          }),
        });
      return id;
    });
  }
  async acceptBriefing(input: Preview, batch: { row: Item; urgent: boolean }[], now: number) {
    if (!batch.length || !input.action.startsWith('voice:')) return false;
    const conflict = new Error('Spoken briefing changed');
    try {
      return await this.db.transaction(async (tx) => {
        const lock = await tx(users)
          .where({ userId: input.userId, revision: input.epoch, enabled: true })
          .update({ revision: input.epoch });
        if (!lock) return false;
        const store = new KnexInsightRepository(tx);
        if (!(await store.consume(input, now))) return false;
        // A conflicting revision or acknowledgement must roll back all receipts,
        // including the one-time claim. Keep lock ordering consistent across calls.
        for (const { row, urgent } of [...batch].sort((a, b) => a.row.id.localeCompare(b.row.id))) {
          if (
            row.userId !== input.userId ||
            !(await store.notify(row, now, { voice: true, urgent, grouped: batch.length > 1 }))
          )
            throw conflict;
        }
        return true;
      });
    } catch (error) {
      if (error === conflict) return false;
      throw error;
    }
  }
  async notify(item: Item, now: number, receipt?: Receipt) {
    return this.db.transaction(async (tx) => {
      const q = () => tx(items).where({ id: item.id, userId: item.userId, revision: item.revision });
      const row = await q().forUpdate().first();
      if (!row || (row.notified !== null && (!receipt || Number(row.notified) !== item.notified)))
        return false;
      // Catch-up review can change on another device without incrementing the item revision.
      if (receipt?.voice && (row.reviewedDigest ?? null) !== (item.reviewedDigest ?? null)) return false;
      const alert = parseAlert(row.alert);
      if (alert.acknowledged) return false;
      const updated = receipt ? sent(alert, receipt, now) : alert;
      await q().update({ notified: now, alert: JSON.stringify(updated) });
      await tx('insight_deliveries')
        .where({ userId: item.userId, itemId: item.id, revision: item.revision })
        .del();
      return true;
    });
  }
  async cleanup(now: number) {
    await this.operations.cleanup(now);
    await this.db('insight_learning').where('expires', '<=', now).del();
    await this.db(intents).where('expires', '<=', now).del();
    await this.db('insight_deliveries')
      .where('created', '<=', now - 900000)
      .andWhere((q) =>
        q
          .where({ briefing: true })
          .orWhereNotExists(
            this.db(items)
              .select('id')
              .where('id', this.db.ref('insight_deliveries.itemId'))
              .where('revision', this.db.ref('insight_deliveries.revision'))
              .whereIn('state', ['active', 'snoozed'])
              .where('expires', '>', now),
          ),
      )
      .del();
    await this.db(usage)
      .where('at', '<', now - 90 * day)
      .del();
    await this.db(items)
      .where('expires', '<=', now)
      .whereIn('state', ['active', 'snoozed'])
      // Expiration is housekeeping. Keep the time of the actual change or review.
      .update({ state: 'expired' });
    const cutoff = now - 30 * day;
    await this.db(items)
      .where((q) => q.where({ state: 'expired' }).where('expires', '<', cutoff))
      .orWhere((q) =>
        q.whereIn('state', ['withdrawn', 'resolved', 'dismissed']).where('updatedAt', '<', cutoff),
      )
      .del();
  }
}

// The owner lock is held. A retry occupies the original slot, but must still
// respect other interruptions, current limits and any newly reserved capacity.
async function renewReservation(
  tx: Knex.Transaction,
  userId: string,
  effect: string,
  bucket: string,
  now: number,
  limit: number,
  plan?: Dispatch,
) {
  if (limit <= 0) return false;
  const others = await currentUsage(tx, userId, bucket, now)
    .whereNot({ effect })
    .orderBy('at', 'desc')
    .limit(limit);
  if (others.length >= limit || (others.length && now - Number(others[0].at) < (plan?.gap ?? 3600000)))
    return false;
  if (plan?.routineLimit !== undefined && ordinaryCount(others) >= plan.routineLimit) return false;
  return !!(await tx(usage).where({ userId, effect }).update({ bucket, at: now }));
}
