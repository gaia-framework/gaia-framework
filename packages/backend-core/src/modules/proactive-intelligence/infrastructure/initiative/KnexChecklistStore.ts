import { evidenceCounts } from '../../application/initiative/Report.js';
import { automationPlan, isLinked } from '../../application/initiative/LinkedPlan.js';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { AppError } from '../../../../shared/types/errorTypes.js';
import {
  canRefresh,
  isCurrent,
  prepareChecklist,
  version,
  type Authority,
  type Grant,
} from '../../application/initiative/ChecklistPolicy.js';
import type { Account, Item, Preview } from '../../application/Ports.js';
import { destination, digest, hash } from '../../application/Selection.js';
import { day, iso, type Candidate } from '../../domain/Insight.js';

const bindings = 'insight_action_bindings';
const grantsTable = { report: 'insight_reports', checklist: 'insight_checklists' } as const;
const receipts = 'insight_initiative_receipts';

export const stale = () =>
  new AppError(409, 'Review this action again. The insight or its permissions changed.');

export interface Receipt {
  status: string;
  summary: string;
  runId?: string;
  conversationId?: string;
}

export interface Context {
  item: Item;
  checklist?: Grant;
  report?: Grant;
}

function operationFor(action: string): Grant['operation'] {
  return action.includes('report') ? 'report' : 'checklist';
}

function target(owner: Account, item: Item) {
  return { userId: owner.userId, itemId: item.id };
}

function proof(
  owner: Account,
  candidate: Candidate,
  context: Context,
  policy: Authority,
  action: string,
  remindAt?: string | null,
): string {
  return digest([
    owner.userId,
    owner.revision,
    context.item.id,
    context.item.revision,
    hash(candidate),
    action,
    remindAt ?? null,
    version,
    context[operationFor(action)]?.grantId,
    context[operationFor(action)]?.prepared,
    context[operationFor(action)]?.plan,
    policy.model,
    policy.modelLimit,
  ]);
}

function activeItems(db: Knex, now: number) {
  return db('insight_items')
    .where('expires', '>', now)
    .where((query) =>
      query
        .where({ state: 'active' })
        .orWhere((due) => due.where({ state: 'snoozed' }).where('snooze', '<=', now)),
    );
}

async function lock(tx: Knex, owner: Account, item: Item, now: number): Promise<boolean> {
  const locked = await tx('insight_accounts')
    .where({
      userId: owner.userId,
      enabled: true,
      revision: owner.revision,
    })
    .update({ revision: owner.revision });
  if (!locked) return false;

  const active = await activeItems(tx, now)
    .where({
      ...destination(item),
      userId: owner.userId,
      id: item.id,
      digest: item.digest,
      revision: item.revision,
    })
    .update({ revision: item.revision });
  return Boolean(active);
}

export class KnexChecklistStore {
  constructor(private readonly db: Knex) {}

  async lookup(owner: Account, candidate: Candidate, now: number): Promise<Context | undefined> {
    const item: Item | undefined = await activeItems(this.db, now)
      .where({
        ...destination(candidate),
        userId: owner.userId,
        digest: hash(candidate),
      })
      .first();
    if (!item) return;

    return this.context(this.db, owner, item, now);
  }

  private async grants(db: Knex, key: { userId: string; itemId: string }): Promise<Grant[]> {
    const rows = await Promise.all(
      (['report', 'checklist'] as const).map(async (operation) => {
        const row = await db(grantsTable[operation]).where(key).first();
        return row ? [{ ...row, operation }] : [];
      }),
    );
    return rows.flat();
  }

  private async context(db: Knex, owner: Account, item: Item, now: number) {
    const rows = await this.grants(db, target(owner, item));
    const context: Context = { item };
    for (const row of rows) {
      if (isCurrent(row, owner, item, now)) context[row.operation] = row;
    }
    return context;
  }

  async bind(
    owner: Account,
    candidate: Candidate,
    context: Context,
    policy: Authority,
    action: string,
    id: string,
  ): Promise<void> {
    const intent = await this.db('insight_intents').where({ id, userId: owner.userId }).first();
    if (!intent) throw stale();
    await this.db(bindings).insert({
      id,
      binding: proof(owner, candidate, context, policy, action, intent.remindAt),
    });
  }

  async admit(
    owner: Account,
    candidate: Candidate,
    context: Context,
    policy: Authority,
    intent: Preview,
    now: number,
  ): Promise<void> {
    const { item } = context;
    const { userId } = owner;
    if (
      intent.userId !== userId ||
      intent.itemId !== item.id ||
      intent.revision !== item.revision ||
      intent.epoch !== owner.revision ||
      Number(intent.expires) <= now
    )
      throw stale();

    await this.db.transaction(async (tx) => {
      if (!(await lock(tx, owner, item, now))) throw stale();
      const latest = await this.context(tx, owner, item, now);
      const frozen = proof(owner, candidate, latest, policy, intent.action, intent.remindAt);
      const consumed = await tx('insight_intents')
        .where({
          id: intent.id,
          ...target(owner, item),
          action: intent.action,
          epoch: owner.revision,
          revision: item.revision,
          used: true,
        })
        .where('expires', '>', now)
        .first();
      if (
        !consumed ||
        (consumed.remindAt ?? null) !== (intent.remindAt ?? null) ||
        !(await tx(bindings).where({ id: intent.id, binding: frozen }).del())
      )
        throw stale();

      const status = await this.apply(tx, owner, latest, intent, now);
      await tx(receipts).insert({
        id: intent.id,
        ...target(owner, item),
        at: now,
        action: intent.action,
        dispatchHash: isLinked(intent.action)
          ? digest([policy.model, automationPlan(candidate, intent, policy.model)])
          : null,
        status,
      });
    });
  }

  private async apply(tx: Knex, owner: Account, context: Context, intent: Preview, now: number) {
    const operation = operationFor(intent.action);
    const { item } = context;
    const grant = context[operation];
    const key = target(owner, item);
    const table = grantsTable[operation];
    if (isLinked(intent.action)) {
      const active = await tx(receipts)
        .where(key)
        .whereNotNull('dispatchHash')
        .whereIn('status', ['pending', 'review_requested', 'dispatching', 'uncertain', 'created'])
        .first('id');
      if (active) throw stale();
      return 'pending';
    }
    switch (intent.action.replace('report', 'checklist')) {
      case 'allow_checklist_refresh': {
        if (grant) throw stale();
        const entry: Omit<Grant, 'operation'> = {
          ...key,
          version,
          grantId: intent.id,
          revision: item.revision,
          digest: item.digest,
          epoch: owner.revision,
          expires: Math.min(now + day, Number(item.expires)),
          uses: 0,
          prepared: null,
          plan: null,
        };
        await tx(table).insert(entry).onConflict(['userId', 'itemId']).merge();
        return 'granted';
      }
      case 'revoke_checklist_refresh':
        if (!grant) throw stale();
        await tx(table).where(key).del();
        return 'revoked';
      case 'review_checklist':
        if (grant?.prepared == null) throw stale();
        return 'reviewed';
      case 'delegate_checklist':
        return 'pending';
      default:
        throw stale();
    }
  }

  async recordConversation(intent: Preview, conversationId: string) {
    const updated = await this.db(receipts)
      .where({
        id: intent.id,
        itemId: intent.itemId,
        userId: intent.userId,
        action: intent.action,
        status: 'pending',
      })
      .whereNull('conversationId')
      .update({ conversationId });
    if (!updated) throw stale();
  }

  async finish(intent: Preview, { status, runId, conversationId }: Receipt): Promise<void> {
    await this.db(receipts)
      .where({ id: intent.id, userId: intent.userId, status: 'pending' })
      .update({ status, runId, conversationId });
  }

  async prepare(
    owner: Account,
    candidate: Candidate,
    item: Item,
    policy: Authority,
    now: number,
  ): Promise<void> {
    const key = target(owner, item);
    const grants = await this.grants(this.db, key);
    for (const grant of grants) {
      if (!canRefresh(owner, candidate, item, grant, policy, now)) continue;
      await this.db.transaction(async (tx) => {
        if (!(await lock(tx, owner, item, now))) return;
        const updated = await tx(grantsTable[grant.operation])
          .where({ ...key, grantId: grant.grantId, uses: grant.uses })
          .where('expires', '>', now)
          .update({
            uses: grant.uses + 1,
            prepared: now,
            plan:
              grant.operation === 'report'
                ? evidenceCounts(candidate, now)
                : prepareChecklist(candidate, now),
          });
        if (!updated) return;
        await tx(receipts).insert({
          ...key,
          id: randomUUID(),
          at: now,
          action: 'refresh_' + grant.operation,
          status: 'prepared',
        });
      });
    }
  }

  async activity(
    owner: Account,
    item: Item,
    readRun: (runId: string, conversationId: string) => Promise<string | undefined>,
  ) {
    if (item.userId !== owner.userId) return [];
    const rows = await this.db(receipts).where(target(owner, item)).orderBy('at', 'desc').limit(20);
    // Only track terminal status for the approved tool-free checklist Run. Never infer
    // creation of a linked external resource from a completed model response.
    const queued = rows.filter(
      (r) => r.action === 'delegate_checklist' && ['queued', 'running'].includes(r.status),
    );
    for (const row of queued.slice(0, 3)) {
      if (!row.runId || !row.conversationId) continue;
      const status = await readRun(row.runId, row.conversationId);
      if (!status) continue;
      const changed = await this.db(receipts)
        .where({ ...target(owner, item), id: row.id, runId: row.runId, status: row.status })
        .update({ status });
      if (changed) row.status = status;
    }
    return rows.map(({ action, status, at, runId, conversationId }) => ({
      action: String(action),
      status: String(status),
      at: iso(Number(at)),
      ...(runId ? { runId: String(runId) } : {}),
      ...(conversationId ? { conversationId: String(conversationId) } : {}),
    }));
  }
}
