// Local worker test. Waits for an actual one-shot task to run in the source conversation.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Insight } from '@gaia-framework/core-sdk';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mts';
import { db, seed } from './ControlsFixture.mts';

const path = root + '/preferences';
const before = await api(path);
assert.ok(before.enabled && !before.reliability.autoReminders && !before.toast && !before.push);
const jobs = () => db('task_definitions');
const alerts = async () =>
  (await api('/notifications')).notifications.filter((n: { type: string }) => n.type === 'insight.available');
try {
  assert.equal((await jobs()).length, 0);
  await api(
    path,
    {
      revision: before.revision,
      reliability: { ...before.reliability, autoReminders: true, leadMinutes: 1 },
      toast: true,
      quietStart: '00:00',
      quietEnd: '00:00',
    },
    'PATCH',
  );
  const { id: userId } = await db('users').where({ email: fixture.email }).first('id');
  const deadline = Math.ceil((Date.now() + 80000) / 60000) * 60000;
  const iso = new Date(deadline).toISOString();
  const quote =
    'I will file the monthly report on ' + iso.slice(0, 10) + ' at ' + iso.slice(11, 16) + ' UTC.';
  const { conversationId } = await seed(userId, false, quote);
  const job = await waitFor(
    async () => jobs().where({ originConversationId: conversationId }).first(),
    'one-shot reminder',
  );
  assert.equal(Number(job.nextTriggerAt), deadline - 60000);
  const result = await waitFor(
    async () =>
      db('task_executions as e')
        .join('messages as m', 'm.id', 'e.messageId')
        .where({ taskDefinitionId: job.id, 'e.status': 'completed' })
        .select('m.content', 'm.conversationId', 'e.scheduledFor')
        .first(),
    'completed reminder',
  );
  assert.equal(result.conversationId, conversationId);
  assert.ok(result.content.includes(quote));
  assert.equal(Number(result.scheduledFor), deadline - 60000);
  await sleep(5000);
  const card: Insight = (await api(root)).items.find((i: Insight) => i.summary === quote);
  assert.equal(card.delivery?.stage, 'completed');
  assert.equal((await jobs()).length, 1);
  assert.equal((await db('task_executions').where({ taskDefinitionId: job.id })).length, 1);
  assert.equal((await alerts()).length, 0);
  console.log(
    'PASS actual timed task, correct conversation and message, single execution and no duplicate interruption',
  );
} finally {
  try {
    await api(
      path,
      {
        revision: (await api(path)).revision,
        toast: false,
        quietStart: before.quietStart,
        quietEnd: before.quietEnd,
        reliability: before.reliability,
      },
      'PATCH',
    );
  } finally {
    await db.destroy();
  }
}
