// Run once per isolated owner. The local harness destroys the whole fixture.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Insight, InsightContinuity, InsightPreferences } from '@gaia-framework/core-sdk';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mts';
import { db, seed } from './ControlsFixture.mts';

const settings = root + '/preferences';
const goals = root + '/continuity';
const original: InsightPreferences = await api(settings);
const update = async (patch: Partial<InsightPreferences>) =>
  api(settings, { revision: (await api(settings)).revision, ...patch }, 'PATCH');
const get = (id: string): Promise<Insight> => api(root + '/' + id);
const response = (item: Insight, action: string, body: object = {}, status = 200): Promise<Insight> =>
  api(root + '/' + item.id + '/response', { revision: item.revision, action, ...body }, 'POST', status);
const item = (quote: string): Promise<Insight> =>
  waitFor(async () => (await api(root)).items.find((x: Insight) => x.summary === quote), 'matching item');
const due = (mins: number) => new Date(Math.floor(Date.now() / 60000 + mins) * 60000).toISOString();
const promise = (what: string, date: string) =>
  'I will ' + what + ' on ' + date.slice(0, 10) + ' at ' + date.slice(11, 16) + ' UTC.';

try {
  assert(original.enabled && original.reliability && !original.push && !original.toast && !original.voice);
  const { id: userId } = await db('users').where({ email: fixture.email }).first('id');
  const tasks = () => db('task_definitions').where({ userId });
  assert.equal((await tasks()).length, 0);
  const earlier = promise('archive the magazine', due(180));
  await seed(userId, false, earlier);
  await item(earlier);
  const policy = {
    ...original.reliability,
    autoReminders: true,
    learnOutcomes: true,
    priorities: ['Production failures', 'Deadlines'],
    retryLimit: 2,
    retryMinutes: 5,
    bypassCooldown: true,
    reserve: 1,
  };
  await update({ personalize: true, reliability: policy });
  const deadline = due(120);
  const quote = promise('prepare the map', deadline);
  const { conversationId } = await seed(userId, false, quote);
  const scheduled = await item(quote);
  const change = await waitFor(async () => {
    const current = await get(scheduled.id);
    return current.delivery?.events.find((e) => ['scheduled', 'uncertain'].includes(e.stage));
  }, 'standing task reservation');
  assert.equal(change.stage, 'scheduled');
  const [task] = await tasks();
  assert.equal(task.executionMode, 'message');
  assert.equal(task.originConversationId, conversationId);
  assert.equal(task.conversationRoutingPolicy, 'reply_to_origin');
  assert.equal(task.targetConversationId, null);
  assert.equal(
    new Date(task.nextTriggerAt).toISOString(),
    new Date(Date.parse(deadline) - 900000).toISOString(),
  );
  await update({
    reliability: { ...policy, autoReminders: false },
    toast: true,
    quietStart: '00:00',
    quietEnd: '00:00',
  });
  const urgent = promise('water the garden', due(21));
  await seed(userId, false, urgent);
  const current = await item(urgent);
  const delivered = await waitFor(async () => {
    const row = await get(current.id);
    return row.delivery?.notificationId && row.delivery.attempts ? row : undefined;
  }, 'in-app notification');
  assert.equal(delivered.delivery?.attempts, 1);
  await response(delivered, 'received', { notificationId: randomUUID() }, 409);
  const receipt = { notificationId: delivered.delivery?.notificationId };
  await Promise.all([response(delivered, 'received', receipt), response(delivered, 'received', receipt)]);
  const received = await get(delivered.id);
  assert.equal(received.delivery?.events.filter((e) => e.stage === 'received').length, 1);
  const ack = await response(received, 'acknowledge');
  const history = await get(ack.id);
  assert.ok(history.revisions?.some((r) => r.revision === ack.revision && r.reason === 'acknowledged'));
  assert.ok(ack.delivery?.acknowledged && ack.read);
  await response(received, 'acknowledge', {}, 409);
  assert.equal((await tasks()).length, 1);
  console.log(
    'PASS opt-in reminder, exact lead time, no backfill, scope, revocation, notification, receipt deduplication and cross-session acknowledgement',
  );
  for (const entry of [ack, await item(earlier)])
    assert.equal((await response(entry, 'useful')).delivery?.outcome, 'useful');
  const before: InsightContinuity = await api(goals);
  assert.equal(before.suggestions?.length, 1);
  const id = before.suggestions![0].id;
  const after = await api(goals, { action: 'accept_suggestion', revision: before.revision, id });
  assert.match(after.suggestions[0].text, /Restore/);
  await api(goals, { action: 'accept_suggestion', revision: after.revision, id }, 'POST', 409);
  const undone = await api(goals, {
    action: 'accept_suggestion',
    revision: after.revision,
    id: after.suggestions[0].id,
  });
  const dismissed = await api(goals, { action: 'dismiss_suggestion', revision: undone.revision, id });
  assert.deepEqual(dismissed.suggestions, []);
  const reset = await api(goals, { action: 'reset', revision: dismissed.revision });
  assert.deepEqual(reset.signals, []);
  assert.equal((await get(ack.id)).delivery?.outcome, undefined);
  assert.deepEqual((await api(settings)).reliability.criticalSources, []);
  console.log(
    'PASS outcome suggestions, stale decisions, reversal, dismissal, reset and unchanged permissions',
  );
} finally {
  try {
    await update({
      personalize: original.personalize,
      toast: original.toast,
      quietStart: original.quietStart,
      quietEnd: original.quietEnd,
      reliability: original.reliability,
    });
  } finally {
    await db.destroy();
  }
}
