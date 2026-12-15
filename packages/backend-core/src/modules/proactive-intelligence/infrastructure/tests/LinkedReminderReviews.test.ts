import { strict as assert } from 'node:assert';
import type { LearnedMemory } from '../../../../core/domain/models/memories/ConsolidatedMemory.js';
import { defaults, personal, day } from '../../domain/Insight.js';
import { linkedReminderReviews } from '../sources/LinkedReminderReviews.js';

const now = Date.UTC(2026, 1, 8, 13);
const owner = {
  userId: 'owner',
  since: now - day,
  revision: 2,
  due: now,
  settings: { ...defaults(), enabled: true, sources: ['learned', 'activity'] },
};
const record: LearnedMemory = {
  id: 'cancelled',
  previousId: 'original',
  kind: 'prospective',
  state: 'cancelled',
  conversationId: 'later',
  messageId: 'message',
  projectId: null,
  basis: 'owner_statement',
  pinned: false,
  observedAt: now - 500,
  supersededAt: null,
  verification: '',
  quote: 'I cancelled checking the fern collection.',
  actions: [{ kind: 'reminder', resourceId: 'task', status: 'created' }],
};
type Task = NonNullable<Awaited<ReturnType<Parameters<typeof linkedReminderReviews>[4]>>>;
const task: Task = {
  id: 'task',
  userId: 'owner',
  status: 'active',
  originConversationId: 'first',
  updatedAt: new Date(now - 1000),
  nextTriggerAt: new Date(now + day),
};
const check = (changes: Partial<Task> = {}, hidden?: string, source: LearnedMemory = record) =>
  linkedReminderReviews(
    owner,
    personal,
    now,
    [source],
    async () => ({ ...task, ...changes }),
    async (id) => id !== hidden,
  );

describe('Reminder review after commitment changes', () => {
  it('asks for review only when both chats are still available in this destination', async () => {
    const [review] = await check();
    assert.equal(review.urgent, false);
    assert.deepEqual(review.actions, []);
    assert.deepEqual(
      review.evidence.map((e) => e.conversationId),
      ['later', 'first'],
    );
    for (const hidden of ['later', 'first']) assert.deepEqual(await check({}, hidden), []);
    assert.deepEqual(await check({}, undefined, { ...record, projectId: 'different' }), []);
    assert.deepEqual(await check({}, undefined, { ...record, observedAt: now - 2 * day }), []);
    assert.deepEqual(await check({}, undefined, { ...record, supersededAt: now }), []);
  });
  it('withdraws after editing, cancellation, expiration or loss of ownership', async () => {
    const changes: Partial<Task>[] = [
      { updatedAt: new Date(now) },
      { status: 'cancelled' },
      { nextTriggerAt: new Date(now) },
      { userId: 'other' },
      { id: 'unrelated' },
    ];
    for (const fields of changes) assert.deepEqual(await check(fields), []);
  });
});
