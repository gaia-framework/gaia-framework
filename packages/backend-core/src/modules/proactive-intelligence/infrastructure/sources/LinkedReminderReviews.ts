import type { Account } from '../../application/Ports.js';
import type { LearnedMemory } from '../../../../core/domain/models/memories/ConsolidatedMemory.js';
import { scheduleChange } from '../../../../core/domain/models/memories/CommitmentChange.js';
import type { TaskDefinition } from '../../../../core/domain/models/tasks/TaskDefinition.js';
import { iso, type Candidate, type Scope } from '../../domain/Insight.js';

type Reminder = Pick<
  TaskDefinition,
  'id' | 'userId' | 'status' | 'originConversationId' | 'updatedAt' | 'nextTriggerAt'
>;

// A conversation can supersede the commitment, never the owner's separate
// task approval. Ask them to check the existing reminder instead of scheduling
// another one or implicitly changing the original time.
export async function linkedReminderReviews(
  account: Account,
  scope: Scope,
  now: number,
  records: LearnedMemory[],
  task: (id: string) => Promise<Reminder | null>,
  authorized: (id: string) => Promise<boolean>,
) {
  const since = Math.max(account.since, account.grantedAt?.learned ?? 0, account.grantedAt?.activity ?? 0);
  const reviews: Candidate[] = [];
  for (const record of records) {
    if (
      record.projectId !== scope.projectId ||
      record.kind !== 'prospective' ||
      record.supersededAt ||
      !record.previousId ||
      record.observedAt < since
    )
      continue;
    const change = scheduleChange(record.quote);
    const link = record.actions?.find((x) => x.kind === 'reminder' && x.status === 'created');
    if (!link || !change || change.state !== record.state || !(await authorized(record.conversationId)))
      continue;
    const reminder = await task(link.resourceId);
    if (
      !reminder ||
      reminder.id !== link.resourceId ||
      reminder.userId !== account.userId ||
      reminder.status !== 'active' ||
      !reminder.originConversationId ||
      !(await authorized(reminder.originConversationId))
    )
      continue;
    const updated = Number(new Date(reminder.updatedAt)),
      at = Number(new Date(reminder.nextTriggerAt));
    if (!(updated >= since && updated < record.observedAt && at > now)) continue;
    reviews.push({
      ...scope,
      kind: 'conflict',
      key: 'reminder-review:' + record.id,
      classification: 'suggestion',
      urgent: false,
      actions: [],
      verifiedAt: iso(now),
      expiresAt: iso(at),
      title:
        record.state === 'cancelled'
          ? 'Check a reminder for a cancelled commitment'
          : 'Check a reminder after a schedule change',
      summary: 'A linked reminder is still scheduled. Review its time or cancel it in Tasks.',
      why: 'Updating the commitment in conversation does not change a separately approved reminder.',
      evidence: [
        {
          source: 'learned',
          label: 'Your change',
          messageId: record.messageId,
          conversationId: record.conversationId,
          excerpt: record.quote,
          observedAt: iso(record.observedAt),
        },
        {
          source: 'activity',
          label: 'Reminder still active',
          excerpt: 'Scheduled for ' + iso(at),
          observedAt: iso(updated),
          conversationId: reminder.originConversationId,
        },
      ],
    });
  }
  return reviews;
}
