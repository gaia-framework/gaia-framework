// Run against a separate, disposable Insights.local owner with no notification providers.
import assert from 'node:assert/strict';
import type { Insight, InsightContinuity, InsightPreferences } from '@gaia-framework/core-sdk';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mts';
import { db, seed } from './ControlsFixture.mts';

const path = root + '/preferences';
const goals = root + '/continuity';
const read = (): Promise<InsightContinuity> => api(goals);
const change = async (body: object, status = 200) =>
  api(goals, { revision: (await read()).revision, ...body }, 'POST', status);
const save = async (body: object, status = 200) =>
  api(path, { revision: (await api(path)).revision, ...body }, 'PATCH', status);
const feedback = (item: Insight, action: string, extra = {}) =>
  api(root + '/' + item.id + '/feedback', { action, revision: item.revision, ...extra });
const original: InsightPreferences = await api(path);

try {
  const { id: userId } = await db('users').where({ email: fixture.email }).first('id');
  const identity = await api('/me/identity');
  if (identity.mode !== 'learn')
    await api('/me/identity', { mode: 'learn', revision: identity.revision }, 'PUT');
  const policy = original.reliability!;
  assert.equal(policy.learnBehavior, false);
  assert.equal(policy.predictiveAlerts, false);
  assert.equal(original.dailyLimit, 3);
  await save({ reliability: { ...policy, learnBehavior: true } }, 400);
  await save({
    personalize: true,
    reflectOnFeedback: true,
    sources: [...new Set([...original.sources, 'identity'])],
    briefingTime: '16:00',
    reliability: { ...policy, learnBehavior: true, planning: true, predictiveAlerts: true },
  });
  const old = { ...policy };
  delete old.learnBehavior;
  delete old.predictiveAlerts;
  const roundTrip = await save({ reliability: { ...old, planning: true } });
  assert.equal(roundTrip.reliability.learnBehavior, true);
  assert.equal(roundTrip.reliability.predictiveAlerts, true);
  await change({ action: 'settings', reviewBehavior: true });
  const example = async (name: string, time = 'at 5 PM') => {
    const quote = 'I will check the inventory of ' + name + ' tomorrow ' + time + '.';
    const { conversationId } = await seed(userId, true, quote);
    return waitFor<Insight>(
      async () =>
        (await api(root)).items.find((x: Insight) =>
          x.evidence.some((e) => e.conversationId === conversationId),
        ),
      name,
    );
  };
  for (const [index, name] of ['olives', 'apples', 'pineapples'].entries()) {
    const card = await example(name);
    await feedback(card, 'snooze', { until: new Date(Date.now() + 3600000).toISOString() });
    const view = await read();
    assert.equal(view.signals.length, index + 1);
    if (index < 2) {
      assert.deepEqual(view.reflections, []);
      assert.deepEqual(view.suggestions, []);
    }
  }
  const review = await waitFor(async () => {
    const data = await read();
    return data.reflections.length ? data : undefined;
  }, 'review of three separate snoozes');
  assert.match(review.reflections[0], /3 commitment.*snoozed/);
  const proposal = review.suggestions!.find((s) => s.effect === 'briefing');
  assert(proposal && !proposal.undo);
  const accepted = await change({ action: 'accept_suggestion', id: proposal.id });
  assert(accepted.suggestions[0].undo);
  await change({ action: 'accept_suggestion', id: proposal.id }, 409);
  await change({ action: 'accept_suggestion', id: accepted.suggestions[0].id });
  const permissions = await api(path);
  assert(!permissions.push && !permissions.voice && !permissions.toast);
  console.log(
    'PASS opt-in, older-client saves, independent actions, identity review, scoped timing advice and reversal',
  );
  await change({ action: 'reset' });
  assert.deepEqual((await read()).reflections, []);
  const next = await example('peaches');
  const actionPath = root + '/' + next.id + '/actions';
  const preview = await api(actionPath + '/preview', { revision: next.revision, action: 'investigate' });
  assert.deepEqual((await read()).signals, []);
  await api(actionPath, { revision: next.revision, previewId: preview.id });
  assert.equal((await read()).signals[0].reason, 'behavior_investigated');
  await api(actionPath, { revision: next.revision, previewId: preview.id }, 'POST', 409);
  const early = await example('bananas', 'at half past two in the afternoon');
  assert(early.confirmedDueAt?.endsWith('T14:30:00.000Z'));
  await feedback(early, 'resolve');
  const answer = await feedback(await example('plums'), 'dismiss');
  const noon = await example('pears', 'by noon');
  assert(noon.confirmedDueAt?.endsWith('T12:00:00.000Z'));
  await feedback(noon, 'read');
  const reasons = (await read()).signals.map((s) => s.reason).sort();
  assert.deepEqual(reasons, ['behavior_dismissed', 'behavior_investigated', 'behavior_resolved_early']);
  await feedback(answer, 'undo');
  assert.equal((await read()).signals.length, 2);
  const ratings = { ...roundTrip.reliability, learnOutcomes: true };
  await save({ reliability: ratings });
  const entry = await example('apricots');
  const rated = await api(root + '/' + entry.id + '/response', {
    revision: entry.revision,
    action: 'prefer_push',
  });
  await feedback(rated, 'dismiss');
  assert.equal((await read()).signals.find((s) => s.id === entry.id)?.reason, 'prefer_push');
  const another = await example('almonds');
  await api(root + '/' + another.id + '/response', { revision: another.revision, action: 'prefer_push' });
  const advice = (await read()).suggestions!.find((s) => s.effect === 'channels');
  assert(advice);
  await change({ action: 'accept_suggestion', id: advice.id }, 400);
  assert.equal((await api(path)).push, false);
  await save({ reliability: policy });
  assert.deepEqual((await read()).signals, []);
  assert.equal((await db('insight_learning').where({ userId })).length, 0);
  await feedback(await example('walnuts'), 'dismiss');
  assert.deepEqual((await read()).signals, []);
  console.log(
    'PASS preview and read neutrality, one-use investigation, early resolution, dismissal, undo and revocation',
  );
} finally {
  await db.destroy();
}
