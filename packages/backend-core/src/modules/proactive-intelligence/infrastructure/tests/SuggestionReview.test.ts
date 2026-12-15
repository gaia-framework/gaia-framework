import { strict as assert } from 'node:assert';
import sinon from 'sinon';
import { InsightWorker } from '../../application/InsightWorker.js';
import type { Account, Sources } from '../../application/Ports.js';
import { reference } from '../../application/Selection.js';
import { decide, suggestions } from '../../application/reliability/Suggestions.js';
import { day, defaults, iso, personal, type Candidate, type InsightSettings } from '../../domain/Insight.js';
import { emptyContinuity, type Signal } from '../../domain/continuity/Continuity.js';
import { defaultPolicy } from '../../domain/reliability/Policy.js';
import { KnexInsightRepository } from '../persistence/KnexInsightRepository.js';

const now = Date.parse('2028-01-11T13:00:00Z');
const topic = { ...personal, kind: 'failure' as const };
const config: InsightSettings = {
  enabled: true,
  shadow: false,
  actionsEnabled: false,
  interruptionCategories: ['failure', 'meeting'],
  dailyNotificationLimit: 3,
  dailyModelLimit: 1,
  model: 'ranker',
  reconcileIntervalMs: 60000,
};

function account(...reasons: Signal['reason'][]) {
  return {
    userId: 'owner',
    revision: 1,
    since: now - day,
    due: now,
    settings: {
      ...defaults(),
      enabled: true,
      personalize: true,
      model: true,
      level: 'proactive' as const,
      sources: ['activity'],
      briefingTime: '15:00',
      reliability: { ...defaultPolicy(), learnOutcomes: true },
    },
    continuity: emptyContinuity(),
    signals: reasons.map((reason, i): Signal => ({
      ...topic,
      id: String(i),
      at: now - i,
      expires: now + day,
      reason,
      ranked: true,
      journal: false,
      source: 'activity',
    })),
  };
}

const mixed = () => account('outcome_useful', 'outcome_missed', 'outcome_incorrect', 'outcome_incorrect');
const options = (a: Account, policy = config) => suggestions(a, personal, policy, now);

describe('Reviewing learned priorities', () => {
  it('keeps an existing hold reversible even after declining a mixed ranking question', () => {
    const a = mixed();
    a.continuity.briefingTopics = [topic];
    const question = options(a).find((s) => s.question);
    assert(question && !question.contextual);
    a.continuity = decide(a, personal, config, now, question.id, false).next;
    const [undo, ...other] = options(a);
    assert.equal(undo.effect, 'briefing');
    assert(undo.undo);
    assert.equal(undo.supportIds, undefined);
    assert.deepEqual(other, []);
    a.continuity = decide(a, personal, config, now, undo.id, true).next;
    assert.deepEqual(a.continuity.briefingTopics, []);
  });

  it('does not relabel poor timing as incorrect evidence or suppress timing advice', () => {
    const a = account('outcome_bad_timing', 'outcome_bad_timing', 'outcome_useful', 'outcome_missed');
    const [offer, ...other] = options(a);
    assert.equal(offer.effect, 'briefing');
    assert.deepEqual(offer.supportIds, ['0', '1']);
    assert.match(offer.text, /poorly timed/);
    assert.deepEqual(other, []);
    a.signals[1].reason = 'outcome_incorrect';
    assert.deepEqual(options(a), []);
  });

  it('keeps a declined question dismissed as more mixed evidence arrives and honors an explicit frequency request', () => {
    const a = mixed();
    const [question] = options(a);
    assert(question.question && question.contextual);
    assert.deepEqual(question.supportIds, ['0', '1', '2', '3']);
    assert.match(question.evidence ?? '', /2 inaccurate/);
    a.continuity = decide(a, personal, config, now, question.id, false).next;
    a.signals.push({ ...a.signals[0], id: 'another' });
    assert.deepEqual(options(a), []);
    a.signals[0].reason = a.signals[1].reason = 'outcome_fewer';
    a.signals.pop();
    const [fewer] = options(a);
    assert.equal(fewer.rule.raise, false);
    assert.deepEqual(fewer.supportIds, ['0', '1']);
    assert(!fewer.question && !fewer.undo);
  });

  it('excludes unrelated, revoked and expired ratings from clarification', () => {
    for (const change of [
      { id: '2' },
      { projectId: 'other' },
      { assistantId: 'other' },
      { source: 'revoked' },
      { expires: now },
    ]) {
      const a = mixed();
      Object.assign(a.signals[3], change);
      assert(!options(a).some((s) => s.question));
    }
  });

  it('requires distinct updates and presents one timing choice at a time', () => {
    const a = account(
      'outcome_bad_timing',
      'outcome_bad_timing',
      'outcome_useful',
      'outcome_missed',
      'outcome_incorrect',
      'outcome_incorrect',
    );
    const [timing, ...others] = options(a);
    assert.equal(timing.effect, 'briefing');
    assert.deepEqual(others, []);
    a.signals[1].id = a.signals[0].id;
    const [question] = options(a);
    assert(question.question && question.contextual);
    assert.deepEqual(question.supportIds, ['2', '3', '4', '5']);
  });

  it('permits undo but never proposes a new timing policy when delivery is unavailable', () => {
    for (const change of [
      { deliveryEnabled: false },
      { notificationsEnabled: false },
      { interruptionCategories: [] },
      { dailyNotificationLimit: 0 },
    ]) {
      const policy = { ...config, ...change };
      const a = mixed();
      assert(!options(a, policy).some((s) => s.contextual));
      const [question] = options(a);
      assert.throws(() => decide(a, personal, policy, now, question.id, true), /no longer available/);
      a.continuity = decide(a, personal, config, now, question.id, true).next;
      a.signals = [];
      const [undo] = options(a, policy);
      assert(undo.contextual && undo.undo && undo.effect === 'briefing');
      a.continuity = decide(a, personal, policy, now, undo.id, true).next;
      assert.deepEqual(a.continuity.contextual, []);
    }
  });
});

function update(kind: Candidate['kind']): Candidate {
  return {
    ...personal,
    kind,
    key: kind,
    title: kind,
    summary: kind,
    why: kind,
    urgent: false,
    classification: 'verified',
    actions: [],
    verifiedAt: iso(now),
    expiresAt: iso(now + day),
    evidence: [{ label: 'Update', source: 'activity', observedAt: iso(now), excerpt: kind }],
  };
}

async function sweep(a: Account) {
  const db = sinon.createStubInstance(KnexInsightRepository);
  const updates = [update('failure'), update('meeting')];
  const rows = updates.map((item) => reference(a, item, now));
  db.due.resolves([]);
  db.due.onFirstCall().resolves([a.userId]);
  db.claim.resolves(true);
  db.sync.resolves(true);
  db.items.resolves(rows);
  db.account.resolves(a);
  db.reserve.resolves(true);
  db.delivery.resolves('notice');
  const rank = sinon.stub<Parameters<Sources['rank']>, ReturnType<Sources['rank']>>().resolves([1, 0]);
  const sources: Sources = {
    catalog: async () => [],
    channels: async () => ({ toast: true, push: false }),
    collect: async () => updates,
    destinations: async () => [personal],
    valid: async () => true,
    voiceAllowed: async () => false,
    investigate: async () => assert.fail('Unexpected investigation'),
    rank,
    notify: async () => {},
  };
  await new InsightWorker(db, sources, config, () => now).sweep();
  assert(db.delivery.calledOnce);
  return { rank, selected: db.delivery.firstCall.args[1].id, failure: rows[0].id };
}

describe('Model ranking after feedback expires', () => {
  it('preserves an active release preference in its own destination only', async () => {
    const a = mixed();
    a.continuity = decide(a, personal, config, now, options(a)[0].id, true).next;
    a.signals = [];
    a.continuity.goals = [
      {
        ...personal,
        id: 'release',
        title: 'SDK',
        state: 'active',
        changedAt: now,
        steps: [{ label: 'npm @demo/sdk@1.0.0', done: false }],
      },
    ];
    const during = await sweep(a);
    assert.equal(during.selected, during.failure);
    assert(during.rank.notCalled);
    a.continuity.contextual = [{ ...topic, projectId: 'other' }];
    const elsewhere = await sweep(a);
    assert(elsewhere.rank.calledOnce);
  });
});
