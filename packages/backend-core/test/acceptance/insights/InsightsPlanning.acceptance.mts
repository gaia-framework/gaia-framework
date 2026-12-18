// With a new disposable owner and a running worker, exercise the actual collection and presentation path.
import assert from 'node:assert/strict';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mts';
import { db, seed } from './ControlsFixture.mts';

type Plan = {
  id: string;
  summary: string;
  confirmedDueAt: string;
  planningNote?: string;
  priority: string;
  actions: string[];
};

const path = root + '/preferences';
const original = await api(path);
const deadline = new Date(Math.floor(Date.now() / 60_000 + 100) * 60_000).toISOString();
const when = ' on ' + deadline.slice(0, 10) + ' at ' + deadline.slice(11, 16) + ' UTC.';
const release = 'I will prepare release notes' + when;
const review = 'I will review billing reports' + when;
const setPlanning = async (planning: boolean, predictiveAlerts = false) => {
  const current = await api(path);
  return api(
    path,
    {
      revision: current.revision,
      reliability: { ...original.reliability, planning, predictiveAlerts, effortMinutes: 60 },
    },
    'PATCH',
  );
};

async function readItems(): Promise<Plan[]> {
  return (await api(root)).items.filter((item: Plan) => [release, review].includes(item.summary));
}

async function ready(): Promise<Plan[] | undefined> {
  const items = await readItems();
  return items.length === 2 ? items : undefined;
}

try {
  assert.ok(original.enabled && original.sources.includes('learned'));
  assert.ok(!original.toast && !original.push && !original.voice && !original.reliability.autoReminders);
  assert.equal(original.reliability.planning, false);
  const { id: userId } = await db('users').where({ email: fixture.email }).first('id');

  // Two tempting observations are outside the owner's permitted history.
  for (const minutes of [75, 90, 120, 250, 350]) {
    const { memoryId, conversationId } = await seed(
      userId,
      false,
      'It took me ' + minutes + ' minutes to prepare release notes.',
    );
    await db('learned_memories').where({ id: memoryId }).update({ kind: 'episodic', state: 'reported' });
    if (minutes === 250) {
      await db('memory_sources')
        .where({ userId, conversationId })
        .update({ observedAt: Date.now() - 86_400_000 });
    }
    if (minutes === 350)
      await db('conversations').where({ id: conversationId, userId }).update({ fresh: true });
  }
  await seed(userId, false, release);
  await seed(userId, false, review);
  const before = await waitFor(ready, 'two conflicting commitments');
  assert.ok(before.every((item) => item.confirmedDueAt === deadline && item.planningNote === undefined));
  console.log('PASS two independently collected commitments, planning off');

  await setPlanning(true);
  const planned = await waitFor(async () => {
    const items = await ready();
    return items?.every((item) => item.planningNote) ? items : undefined;
  }, 'planning on');
  for (const item of planned) {
    const prior = before.find((entry) => entry.id === item.id);
    assert.ok(prior);
    assert.equal(item.priority, prior.priority);
    assert.deepEqual(item.actions, prior.actions);
    assert.match(item.planningNote!, /2 commitments due by then may need 150 min/);
    const detail = await api(root + '/' + item.id);
    assert.equal('meetingEnd' in detail || 'effortHistory' in detail, false);
    if (item.summary === release) assert.match(detail.planningNote, /median of 90 min from 3 past reports/);
    else assert.match(detail.planningNote, /default of 60 min/);
  }
  console.log(
    'PASS fallback and historical median exclude pre-consent and Fresh records, same IDs and action permissions',
  );

  assert.equal(original.reliability.predictiveAlerts, false);
  const opted = await setPlanning(true, true);
  assert.equal(opted.reliability.predictiveAlerts, true);
  const windows = await waitFor(ready, 'predictive planning');
  // Two commitments compete for ~99 minutes. Their keys decide which is
  // scheduled first, but promising both a start would double-book the owner.
  assert.equal(windows.filter(item => item.planningNote?.includes('start by')).length, 1);
  assert.equal(windows.filter(item => item.planningNote?.includes('No uninterrupted')).length, 1);
  for (const item of windows) {
    const expected = item.summary === release ? 90 : 60;
    if (item.planningNote?.includes('start by'))
      assert.match(item.planningNote, new RegExp('start by .+ for ' + expected + ' uninterrupted minutes'));
    else
      assert.ok(item.planningNote?.includes('No uninterrupted ' + expected + '-minute window remains.'));
    assert.equal(item.confirmedDueAt, deadline);
    assert.equal(item.priority, before.find((prior) => prior.id === item.id)?.priority);
    const detail = await api(root + '/' + item.id);
    assert.equal(detail.delivery.attempts, 0);
    for (const privateField of ['latest', 'plannedStart', 'forecast', 'effortHistory', 'meetingEnd'])
      assert.equal(privateField in detail, false);
  }
  await setPlanning(true);
  const advisoryOnly = await waitFor(ready, 'predictive opt-out');
  assert.ok(advisoryOnly.every((item) => item.planningNote && !item.planningNote.includes('start by')));
  console.log('PASS predictive estimates preserve the confirmed times and cannot enable notifications');

  await setPlanning(false);
  const disabled = await waitFor(ready, 'planning disabled');
  assert.ok(disabled.every((item) => item.planningNote === undefined));
  console.log('PASS opt-out immediately removed hints on both deadlines');

  // A new source grant may not reuse records authorized under the old one.
  const saved = await api(path);
  const removed = await api(
    path,
    {
      revision: saved.revision,
      sources: original.sources.filter((source: string) => source !== 'learned'),
    },
    'PATCH',
  );
  await api(path, { revision: removed.revision, sources: original.sources }, 'PATCH');
  await setPlanning(true);
  await seed(userId, false, release);
  await seed(userId, false, review);
  const regranted = await waitFor(ready, 'commitments after source regrant');
  for (const item of regranted) {
    assert.match(item.planningNote!, /2 commitments due by then may need 120 min/);
    assert.doesNotMatch(item.planningNote!, /median/);
  }
  console.log('PASS regrant excludes earlier reports and uses the explicit fallback');
} finally {
  try {
    const latest = await api(path);
    if (latest.revision !== original.revision)
      await api(
        path,
        { revision: latest.revision, sources: original.sources, reliability: original.reliability },
        'PATCH',
      );
  } finally {
    await db.destroy();
  }
}
