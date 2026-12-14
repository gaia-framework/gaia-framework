import { strict as assert } from 'node:assert';
import { feedbackReflection } from '../../application/FeedbackReflection.js';
import { observed } from '../../application/reliability/Behavior.js';
import { reference } from '../../application/Selection.js';
import { reducesAccess } from '../../domain/Consent.js';
import { defaultPolicy } from '../../domain/reliability/Policy.js';
import { feedbackScore } from '../../domain/reliability/Ranking.js';
import { day, defaults, personal, iso, type Candidate } from '../../domain/Insight.js';
import type { Signal } from '../../domain/continuity/Continuity.js';
import { memoryRules } from '../../domain/MemoryRules.js';

const now = Date.parse('2028-01-11T13:00:00Z');
const account = {
  userId: 'owner',
  revision: 1,
  since: now - day,
  due: now,
  settings: {
    ...defaults(),
    enabled: true,
    personalize: true,
    reflectOnFeedback: true,
    sources: ['identity', 'learned'],
    reliability: { ...defaultPolicy(), planning: true },
  },
};
const candidate: Candidate = {
  ...personal,
  key: 'example',
  title: 'Run failed',
  summary: 'Status',
  kind: 'failure',
  classification: 'verified',
  urgent: false,
  actions: [],
  verifiedAt: iso(now),
  expiresAt: iso(now + day),
  why: 'Status',
  evidence: [
    {
      source: 'learned',
      label: 'fact',
      excerpt: 'report',
      observedAt: iso(now),
      messageId: 'source',
      conversationId: 'chat',
    },
  ],
};
const row = reference(account, candidate, now);
const records: Signal[] = Array.from({ length: 3 }, (_, i) => ({
  ...personal,
  id: String(i),
  kind: 'failure',
  source: 'learned',
  at: now - i * day,
  expires: now + day,
  ranked: true,
  journal: false,
  reason: 'behavior_investigated',
}));
const rank = (signals: Signal[], c = candidate) => feedbackScore(c, signals, now, true, true, true);

describe('Behavioral consent and evidence', () => {
  it('does not allow new learning or planning grants during an operator pause', () => {
    const current = account.settings;
    for (const name of ['learnBehavior', 'predictiveAlerts']) {
      const updated = { ...current, reliability: { ...current.reliability, [name]: true } };
      assert(!reducesAccess(current, updated));
      assert(reducesAccess(updated, current));
    }
  });
  it('separates corrections, prior completion and timing from an explicit frequency request', () => {
    for (const reason of [
      'outcome_incorrect',
      'inaccurate',
      'outcome_already_done',
      'outcome_bad_timing',
      'wrong_timing',
      'outcome_accurate',
    ] as const)
      assert.equal(rank([{ ...records[0], reason }]), 0);
    assert(rank([{ ...records[0], reason: 'outcome_fewer' }]) < 0);
  });
  it('requires distinct, matching, recent actions before breaking routine ties', () => {
    assert(rank(records) > 0);
    assert(rank(records.map((s) => ({ ...s, reason: 'behavior_dismissed' }))) < 0);
    assert.equal(rank([records[0], records[0], records[1]]), 0);
    assert.equal(rank([...records, { ...records[0], id: '4', reason: 'behavior_dismissed' }]), 0);
    assert.equal(rank(records.map((s) => ({ ...s, reason: 'behavior_snoozed' }))), 0);
    assert.equal(rank(records.map((s) => ({ ...s, reason: 'behavior_resolved_early' }))), 0);
    assert.equal(rank(records.map((s) => ({ ...s, expires: now }))), 0);
    assert.equal(rank(records, { ...candidate, projectId: 'other' }), 0);
    assert.equal(rank(records, { ...candidate, assistantId: 'other' }), 0);
    assert.equal(rank(records, { ...candidate, urgent: true }), 0);
    assert.equal(
      rank(records, { ...candidate, evidence: [{ ...candidate.evidence[0], source: 'activity' }] }),
      0,
    );
    assert.equal(feedbackScore(candidate, records, now, true, true), 0);
  });
  it('keeps explicit boundaries even when evidence conflicts', () => {
    const ratings: Signal[] = [
      { ...records[0], reason: 'outcome_useful' },
      { ...records[1], reason: 'outcome_incorrect' },
    ];
    assert.equal(rank(ratings), 0);
    assert(rank([...ratings, { ...records[2], reason: 'outcome_fewer' }]) < 0);
    assert.equal(observed(row, 'read', candidate), undefined);
    assert.equal(observed({ ...row, updatedAt: now + day }, 'investigate', candidate), undefined);
    assert.equal(observed({ ...row, notified: now }, 'resolve', candidate), undefined);
    assert.equal(observed({ ...row, alert: { notificationId: 'pending' } }, 'resolve', candidate), undefined);
    assert.equal(observed(row, 'dismiss', { ...candidate, historical: true }), undefined);
  });
  it('explains timing with a recorded lead time and never equates an offer with receipt', () => {
    const context = {
      account,
      candidate: { ...candidate, confirmedDueAt: iso(now + 10 * 60_000) },
      action: 'missed' as const,
    };
    const offered = feedbackReflection({ ...row, notified: now }, context);
    const missed = feedbackReflection(row, context);
    assert(offered && 'record' in offered && missed && 'record' in missed);
    assert.match(offered.record.content, /10 minutes/);
    assert.match(missed.record.content, /No alert was recorded/);
    assert.equal(feedbackReflection(row, { ...context, action: 'snooze' }), undefined);
  });
});

describe('Spoken clock safeguards', () => {
  const detect = (quote: string) =>
    memoryRules([{ id: 'one', quote, basis: 'prospective', observed: now }], personal, now, 'UTC')
      .map((c) => c.confirmedDueAt)
      .filter(Boolean);
  it('uses an explicit day and period to resolve conversational clocks', () => {
    assert.deepEqual(
      detect('You can count on me to call the studio at half past nine in the morning tomorrow.'),
      ['2028-01-12T09:30:00.000Z'],
    );
    assert.deepEqual(detect('I am on the hook to file the permit by midday tomorrow.'), [
      '2028-01-12T12:00:00.000Z',
    ]);
  });
  it('abstains on conflicting clocks, tentative or third-party commitments and incomplete dates', () => {
    for (const statement of [
      'You can count on me to try to call by noon tomorrow.',
      'Count on me to call by noon tomorrow if I am free.',
      'Count on my partner to file by noon tomorrow.',
      'I am on the hook to call by noon.',
      'I will return the box at noon tomorrow at 2 pm.',
      'I will return the box at a quarter past two tomorrow.',
      'I will return the box at half past ten this afternoon.',
      'I will call at noon tomorrow morning at 10 am.',
    ])
      assert.deepEqual(detect(statement), [], statement);
  });
});
