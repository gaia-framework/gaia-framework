import type { FeedbackReflection } from '../../../../core/infrastructure/persistence/repositories/identity/RecordFeedbackReflection.js';
import { feedbackReflection } from '../../application/FeedbackReflection.js';
import { rememberDecision } from './ContinuityStore.js';
import { recordRevision } from './DecisionIndex.js';
import { outcomes } from '../../domain/reliability/Policy.js';
import type { Candidate } from '../../domain/Insight.js';
import type { Knex } from 'knex';
import { event, reacted, type AlertStore } from '../../application/reliability/Alerts.js';
import type { Account, Item } from '../../application/Ports.js';
import type { Reaction } from '../../application/reliability/Contract.js';
import type { Alert } from '../../domain/reliability/Policy.js';

export const parseAlert = (raw: string | null): Alert => (raw ? JSON.parse(raw) : {});

/** Recheck the same active window as Selection.awake under the transaction lock. */
export function requireAwake(query: Knex.QueryBuilder, now: number) {
  query.where((state) =>
    state
      .where({ state: 'active' })
      .orWhere((row) => row.where({ state: 'snoozed' }).where('snooze', '<=', now)),
  );
}

// A returning source is reverified under the same grants and fingerprint.
// Keep owner choices and retry limits only for the same confirmed instant.
// A receipt for the old card must never authorize a response on the new one.
export function restoredAlert(previous: Alert) {
  const { deadline, protected: protect, acknowledged, attempts, urgentAlerted, task } = previous;
  return JSON.stringify({ deadline, protected: protect, acknowledged, attempts, urgentAlerted, task });
}

function responseReason(action: Reaction['action']) {
  switch (action) {
    case 'received':
      return undefined;
    case 'acknowledge':
      return 'acknowledged';
    case 'protect':
      return 'deadline_protected';
    case 'unprotect':
      return 'deadline_unprotected';
    default:
      // Feedback may be cleared. Avoid retaining the specific rating in revision history.
      return 'alert_feedback_changed';
  }
}

export class KnexAlerts implements AlertStore {
  constructor(
    private readonly db: Knex,
    private readonly reflect?: (tx: Knex.Transaction, event: FeedbackReflection) => Promise<void>,
  ) {}
  private async update(
    a: Account,
    item: Item,
    now: number,
    reason: string | undefined,
    edit: (s: Alert, tx: Knex.Transaction) => Promise<Alert | undefined> | Alert | undefined,
  ) {
    return await this.db.transaction(async (tx) => {
      const { userId, revision } = a;
      if (!(await tx('insight_accounts').where({ userId, revision, enabled: true }).update({ revision })))
        return false;
      const q = () =>
        tx('insight_items')
          .where({ userId, id: item.id, revision: item.revision, digest: item.digest })
          .modify(requireAwake, now)
          .where('expires', '>', now);
      const row = await q().forUpdate().first();
      if (!row) return false;
      const next = await edit(parseAlert(row.alert), tx);
      if (!next) return false;
      const changed = await q().update({
        alert: JSON.stringify(next),
        ...(next.acknowledged && { seen: true }),
        ...(reason && { revision: item.revision + 1 }),
      });
      if (changed && reason) await recordRevision(tx, item.id, item.revision + 1, now, reason);
      return !!changed;
    });
  }
  respond(a: Account, item: Item, candidate: Candidate, cmd: Reaction, now: number) {
    return this.update(a, item, now, responseReason(cmd.action), async (s, tx) => {
      const outcome = outcomes.find((o) => o === cmd.action);
      if (outcome || cmd.action === 'clear_outcome') {
        const context = { account: a, candidate, action: outcome ?? ('undo' as const) };
        const updated = { ...item, updatedAt: now };
        await rememberDecision(tx, updated, context);
        const event = feedbackReflection(updated, context);
        if (event && this.reflect) await this.reflect(tx, event);
      }
      if (cmd.action === 'received') {
        if (!cmd.notificationId || s.notificationId !== cmd.notificationId) return;
        if (s.receivedAt) return s;
      }
      return reacted({ ...s, deadline: item.alert?.deadline }, cmd, now);
    });
  }
  reminder(a: Account, item: Item, task: NonNullable<Alert['task']>, claim: boolean) {
    return this.update(a, item, task.at, undefined, (s) => {
      if (
        claim &&
        s.task &&
        (s.task.stage !== 'pending' || s.task.id !== task.id || s.task.at + 120000 > task.at)
      )
        return;
      if (!claim && s.task?.id !== task.id) return;
      return event(
        { ...s, task },
        task.stage,
        task.stage === 'scheduled'
          ? 'Scheduled a reminder for ' + task.dueAt + '.'
          : task.stage === 'pending'
            ? 'Preparing an authorized reminder.'
            : 'Check the reminder in Scheduled tasks.',
        task.at,
      );
    });
  }
}
