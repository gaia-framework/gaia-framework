import { feedbackReflection, type FeedbackContext } from '../../application/FeedbackReflection.js';
import { signals, persistChoices, rememberDecision, reviewPatterns } from './ContinuityStore.js';
import type { ContinuityUpdate } from '../../domain/continuity/Continuity.js';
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
  async save(
    a: Account,
    p: Preferences,
    now: number,
    channels?: ChannelChanges,
    continuity?: ContinuityUpdate,
  ) {
    return this.db.transaction(async (tx) => {
      const { userId } = a;
      const changed = a.settings.enabled !== p.enabled;
      const grants = Object.fromEntries(p.sources.map((s) => [s, changed ? now : (a.grantedAt?.[s] ?? now)]));
      if (p.clarifyDates && !p.shadow && !p.paused) grants.clarifyDates = a.grantedAt?.clarifyDates ?? now;
      if (p.reflectOnFeedback && !p.shadow && !p.paused)
        grants.reflectOnFeedback = a.grantedAt?.reflectOnFeedback ?? now;
      const update = {
        settings: JSON.stringify(p),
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
        if (!previous) {
          await tx(items).insert(row);
          await indexDecision(tx, row, inputs?.get(row.digest));
          updated = true;
        } else if (previous.digest !== row.digest || previous.state === 'withdrawn') {
          updated = true;
          await indexDecision(tx, row, inputs?.get(row.digest), previous);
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
              reviewedDigest: null,
              seen: !milestoneChanged && (muted || Boolean(previous.seen)),
              ...(milestoneChanged && { notified: null }),
            });
        }
      }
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
      if (changed && context) await rememberDecision(tx, row, context);
      if (changed && context && this.reflect) {
        const event = feedbackReflection(row, context);
        if (event) await this.reflect(tx, event);
      }
      return !!changed;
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
      const type = bucket.split(':')[0];
      const recent = tx(usage).where({ userId });
      if (type === 'model' || type === 'alert') {
        recent.andWhere((q) =>
          q
            .where({ bucket })
            .orWhere((inner) => inner.where('bucket', 'like', type + ':%').andWhere('at', '>', now - day)),
        );
      } else recent.andWhere({ bucket });
      const rows = await recent.orderBy('at', 'desc').limit(limit);
      if (rows.length + effects.length > limit || (rows.length && now - Number(rows[0].at) < gap))
        return false;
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
  ) {
    const { userId, revision: epoch } = account;
    const binding = { userId, itemId: item.id, revision: item.revision, epoch, briefing };
    return this.db.transaction(async (tx) => {
      const locked = await tx(users)
        .where({ userId, revision: epoch, enabled: true })
        .update({ revision: epoch });
      if (!locked) return;
      const current = await tx(items)
        .where({ id: item.id, userId, revision: item.revision })
        .whereNull('notified')
        .where('expires', '>', now)
        .first();
      if (
        !current ||
        current.seen ||
        (account.continuity?.smartCatchUp && current.reviewedDigest === current.digest)
      )
        return;
      const pending = await tx('insight_deliveries').where(binding).first();
      if (pending) return now - Number(pending.created) < 900000 ? String(pending.id) : undefined;
      const key = briefing ? 'digest:' + date : 'alert:' + item.id;
      const reserved = await new KnexInsightRepository(tx).reserve(
        userId,
        epoch,
        key,
        'alert:' + date,
        limit,
        now,
        3600000,
      );
      if (!reserved) return;
      await tx('insight_deliveries').insert({ id, ...binding, created: now });
      return id;
    });
  }
  async notify(item: Item, now: number) {
    return Boolean(
      await this.db(items)
        .where({ id: item.id, userId: item.userId, revision: item.revision })
        .whereNull('notified')
        .update({ notified: now }),
    );
  }
  async cleanup(now: number) {
    await this.operations.cleanup(now);
    await this.db('insight_learning').where('expires', '<=', now).del();
    await this.db(intents).where('expires', '<=', now).del();
    await this.db('insight_deliveries')
      .where('created', '<', now - 900000)
      .del();
    await this.db(usage)
      .where('at', '<', now - 90 * day)
      .del();
    await this.db(items)
      .where('expires', '<=', now)
      .whereIn('state', ['active', 'snoozed'])
      .update({ state: 'expired', updatedAt: now });
    await this.db(items)
      .where('updatedAt', '<', now - 30 * day)
      .whereIn('state', ['expired', 'withdrawn', 'resolved', 'dismissed'])
      .del();
  }
}
