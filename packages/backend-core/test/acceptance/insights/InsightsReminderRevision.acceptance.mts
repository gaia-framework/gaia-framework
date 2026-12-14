import assert from 'node:assert/strict';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mts';
import { seed, db } from './ControlsFixture.mts';
import { changeInNewChat } from './ReminderRevision.mts';

const prefs = root + '/preferences';
const before = await api(prefs);
try {
  assert(before.enabled && !before.reliability.autoReminders);
  const { id: userId } = await db('users').where({ email: fixture.email }).first('id');
  const { memoryId: preference } = await seed(userId, false, 'I prioritize deadlines.');
  await db('learned_memories').where({ id: preference }).update({ kind: 'user_model', state: 'reported' });
  await api(
    prefs,
    {
      revision: before.revision,
      personalize: true,
      reliability: { ...before.reliability, autoReminders: true },
    },
    'PATCH',
  );
  const { memoryId } = await seed(userId);
  const linked = async (memoryId: string) =>
    db('memory_actions').where({ memoryId, kind: 'reminder', status: 'created' }).first();
  const link = await waitFor(() => linked(memoryId), 'automatic reminder action link');
  const tasks = () => db('task_definitions').where({ userId }).select('id', 'status', 'nextTriggerAt');
  const initial = await tasks();
  assert.equal(initial.length, 1);
  assert.equal(initial[0].id, link.resourceId);
  const revised = await changeInNewChat(
    db,
    userId,
    memoryId,
    'I rescheduled checking the fern collection to tomorrow at 6 PM.',
    'open',
  );
  assert.equal((await linked(revised)).resourceId, link.resourceId);
  assert.deepEqual(await tasks(), initial);
  const cancelled = await changeInNewChat(
    db,
    userId,
    revised,
    'I cancelled checking the fern collection.',
    'cancelled',
  );
  assert.equal((await linked(cancelled)).resourceId, link.resourceId);
  assert.deepEqual(await tasks(), initial);
  console.log(
    'PASS pre-existing preference, automatic task and two cross-chat revisions. One authorized task retained for owner review.',
  );
} finally {
  try {
    await api(
      prefs,
      {
        revision: (await api(prefs)).revision,
        personalize: before.personalize,
        reliability: before.reliability,
      },
      'PATCH',
    );
  } finally {
    await db.destroy();
  }
}
