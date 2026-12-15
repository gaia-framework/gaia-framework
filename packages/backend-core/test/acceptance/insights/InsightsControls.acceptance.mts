import assert from 'node:assert/strict';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mts';
import { db, seed } from './ControlsFixture.mts';
const path = root + '/preferences';
const identity = '/me/identity';
const entries = async () =>
  (await api(identity + '/journal?kind=reflection')).entries.filter((e: { content: string }) =>
    e.content.startsWith('Insights feedback'),
  );
const save = async (changes: object) =>
  api(path, { revision: (await api(path)).revision, ...changes }, 'PATCH');
try {
  const { id: userId } = await db('users').where({ email: fixture.email }).first('id');
  const prefs = await api(path);
  const revision = prefs.revision;
  const results = await Promise.allSettled(
    [true, false].map((push) => api(path, { revision, push, dailyLimit: 0 }, 'PATCH')),
  );
  const successes = results.filter((r) => r.status === 'fulfilled');
  assert.equal(successes.length, 1);
  const conflict = results.find((r) => r.status === 'rejected');
  assert.match(String(conflict?.reason), /409/);
  const saved = await api(path);
  assert.equal(saved.revision, revision + 1);
  assert.equal(saved.push, successes[0].value.push);
  const revoked = await save({ push: false });
  await api(path, { revision: saved.revision, push: true }, 'PATCH', 409);
  assert.equal((await api(path)).push, false);
  assert.equal(revoked.revision, revision + 2);
  console.log('PASS concurrent delivery preferences, stale push grant refused after revocation');
  const current = await api(identity);
  if (current.mode !== 'learn') await api(identity, { mode: 'learn', revision: current.revision }, 'PUT');
  const enabled = await save({
    sources: [...new Set([...prefs.sources, 'identity'])],
    personalize: true,
    reflectOnFeedback: true,
    model: true,
  });
  assert.equal(enabled.reflectOnFeedback, true);
  const { conversationId } = await seed(userId, true);
  const card = () =>
    api(root).then((r) => r.items.find((item: { confirmedDueAt?: string }) => !!item.confirmedDueAt));
  const item = await waitFor(card, 'timed item');
  assert.ok(item.evidence.some((e: { conversationId: string }) => e.conversationId === conversationId));
  const request = { action: 'create_reminder', revision: item.revision };
  const endpoint = root + '/' + item.id;
  const preview = endpoint + '/actions/preview';
  const due = Date.parse(item.confirmedDueAt);
  for (const [reminderTiming, delta] of Object.entries({
    before_15m: 15,
    before_1h: 60,
    deadline: 0,
    morning: 480,
    custom: 7,
  })) {
    const time = new Date(due - delta * 60000).toISOString();
    const plan = await api(preview, {
      ...request,
      reminderTiming,
      ...(reminderTiming === 'custom' && { remindAt: time }),
    });
    assert.ok(plan.description.includes(time));
  }
  for (const invalid of [Date.now() - 1000, due + 1000])
    await api(
      preview,
      { ...request, reminderTiming: 'custom', remindAt: new Date(invalid).toISOString() },
      'POST',
      400,
    );
  assert.equal((await entries()).length, 0);
  const changed = await api(endpoint + '/feedback', { revision: item.revision, action: 'wrong_timing' });
  assert.equal((await entries()).length, 1);
  await api(endpoint + '/feedback', { revision: changed.revision, action: 'undo' });
  assert.equal((await entries()).length, 0);
  const latest = await card();
  const intent = await api(preview, { ...request, revision: latest.revision, reminderTiming: 'deadline' });
  await save({ shadow: true });
  assert.equal((await api(root)).items.length, 0);
  assert.equal((await api(root + '/status')).shadow, true);
  await api(endpoint + '/actions', { previewId: intent.id, revision: latest.revision }, 'POST', 409);
  const restored = await save({ shadow: false, reflectOnFeedback: false, dailyLimit: 0, dailyModelLimit: 0 });
  assert.equal(restored.dailyModelLimit, 0);
  assert.equal(restored.dailyLimit, 0);
  const last = await waitFor(card, 'restored');
  await api(endpoint + '/feedback', { revision: last.revision, action: 'inaccurate' });
  assert.equal((await entries()).length, 0);
  console.log(
    'PASS deadline, negative times, journal opt-in, undo, consent withdrawal, stale intent and daily zero limits',
  );
} finally {
  await db.destroy();
}
