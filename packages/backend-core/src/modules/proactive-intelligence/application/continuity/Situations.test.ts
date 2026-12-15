import { strict as assert } from 'node:assert';
import { day, defaults, iso, personal, type Candidate } from '../../domain/Insight.js';
import { emptyContinuity, type Goal, type Signal } from '../../domain/continuity/Continuity.js';
import { type Checks, type ConsumerEvidence, type Publication } from '../../domain/continuity/Tracking.js';
import { defaultPolicy } from '../../domain/reliability/Policy.js';
import { reference, type Match } from '../Selection.js';
import type { Account } from '../Ports.js';
import { catchUpGroups, investigation, summarizeFeedback } from './Briefing.js';
import { goalCandidates } from './GoalProgress.js';
import { situationBatch } from './Situations.js';

const now = Date.parse('2026-12-14T12:30:00Z');
const source = 'github:framework';
const pkg: Publication = { kind: 'npm', name: '@demo/sdk', version: '1.2.3' };
const npm = 'npm @demo/sdk@1.2.3';
const release = 'release demo/framework v1.2.3';
const pr = 'pr demo/framework#12';
const message = {
  label: 'Message',
  observedAt: iso(now),
  source: 'learned',
  excerpt: 'I will follow up tomorrow.',
  conversationId: 'chat',
  messageId: 'one',
};
const goal: Goal = {
  ...personal,
  id: '1',
  title: 'Framework rollout',
  state: 'active',
  changedAt: now,
  steps: [pr, release, npm, 'Review rollout'].map((label) => ({ label, done: false })),
};
function consumer(name: string, relation: ConsumerEvidence['relation'], failure = false): ConsumerEvidence {
  return {
    source: 'github:' + name,
    target: pkg,
    repository: 'demo/' + name,
    manifest: 'package.json',
    declaration: '1.2.3',
    relation,
    compatibilityFailure: failure,
  };
}
function fixture() {
  const consumers = [
    consumer('android', 'pinned'),
    consumer('windows', 'allows'),
    consumer('example', 'older', true),
    consumer('manual', 'review'),
    consumer('revoked', 'pinned'),
  ];
  const github = {
    source,
    url: 'https://github.com/demo/framework/pull/12',
    label: pr,
    observedAt: iso(now),
    excerpt: 'Merged',
  };
  const checks: Checks = new Map([
    [pr, { done: true, source, url: github.url, detail: 'Merged' }],
    [
      release,
      {
        done: true,
        source,
        detail: 'Released',
        url: 'https://github.com/demo/framework/releases/tag/v1.2.3',
      },
    ],
    [npm, { done: true, detail: 'Published', consumers }],
  ]);
  const account: Account = {
    userId: 'one',
    since: now,
    due: now,
    revision: 2,
    settings: {
      ...defaults(),
      enabled: true,
      investigate: true,
      sources: [source, 'learned', ...consumers.slice(0, -1).map((row) => row.source)],
      reliability: { ...defaultPolicy(), discoverDependencies: true },
    },
    continuity: { ...emptyContinuity(), smartCatchUp: true, backgroundInvestigations: true, goals: [goal] },
  };
  const entry = (c: Candidate): Match => ({ row: reference(account, c, now), candidate: c });
  const anchor = entry(goalCandidates(account, personal, now, checks)[0]);
  const linked = entry({
    ...personal,
    kind: 'dependency',
    key: 'pr',
    title: 'PR merged',
    summary: 'Dependency',
    why: 'Updated',
    classification: 'verified',
    verifiedAt: iso(now),
    expiresAt: iso(now + day),
    urgent: false,
    evidence: [github, message],
    actions: [],
  });
  const commitment = entry({
    ...linked.candidate,
    kind: 'commitment',
    key: 'commitment',
    title: 'Follow up',
    evidence: [message],
  });
  return { account, anchor, checks, linked, commitment, entry };
}

describe('Current, evidence-linked situations', () => {
  it('ties an exact PR and the original commitment to visible publication and manifest evidence', () => {
    const { anchor, checks, linked, commitment } = fixture();
    const groups = catchUpGroups([linked, commitment, anchor], [goal], checks);
    assert.equal(groups.length, 1);
    const [group] = groups;
    assert.deepEqual(group.itemIds, [anchor.row.id, linked.row.id, commitment.row.id]);
    assert.equal(group.title, goal.title);
    assert.match(group.summary, /#12 merged/);
    assert.match(group.summary, /published on GitHub/);
    assert.match(group.summary, /@demo\/sdk@1\.2\.3 published on npm/);
    assert.match(group.summary, /Exact pins: demo\/android/);
    assert.match(group.summary, /ranges allow the update: demo\/windows/);
    assert.match(group.summary, /demo\/example\. The cause is unverified/);
    assert.match(group.summary, /Check the declared versions in demo\/manual/);
    assert.match(group.summary, /Next step: Review rollout/);
    assert.doesNotMatch(group.summary, /revoked|are ready|caused by/);
    assert.deepEqual(situationBatch(linked, [commitment, anchor], [goal]), [linked, anchor, commitment]);
    assert.deepEqual(situationBatch(anchor, [linked, commitment], [goal]), [anchor, linked, commitment]);
  });

  it('limits new claims to supported milestones before the first unmet step', () => {
    const { account, checks, entry } = fixture();
    checks.set(release, { source, done: false, detail: 'Not published.' });
    const anchor = entry(goalCandidates(account, personal, now, checks)[0]);
    const [group] = catchUpGroups([anchor], [goal], checks);
    assert.match(group.summary, /#12 merged/);
    assert.match(group.summary, /Not published/);
    assert.doesNotMatch(group.summary, /published on npm|android|example/);
    account.settings.reliability!.discoverDependencies = false;
    checks.set(release, { source, done: true, detail: 'Published.' });
    const next = entry(goalCandidates(account, personal, now, checks)[0]);
    assert.doesNotMatch(catchUpGroups([next], [goal], checks)[0].summary, /android|example/);
  });

  it('excludes conversational coincidence, historical evidence, cross-scope items and ambiguous goals', () => {
    const { anchor, linked, checks, commitment, entry } = fixture();
    const other = entry({
      ...commitment.candidate,
      key: 'other',
      evidence: [{ ...message, messageId: 'two' }],
    });
    assert.doesNotMatch(investigation(other.candidate, [linked.candidate]).investigation!, /Related updates/);
    assert.match(investigation(commitment.candidate, [linked.candidate]).investigation!, /PR merged/);
    const more = [
      other,
      entry({ ...linked.candidate, projectId: 'work' }),
      entry({ ...linked.candidate, assistantId: 'Atlas' }),
      entry({ ...linked.candidate, historical: true }),
      entry({ ...linked.candidate, covered: true }),
      entry({ ...linked.candidate, urgent: true }),
      entry({ ...linked.candidate, evidence: [{ ...linked.candidate.evidence[0], source: 'github:other' }] }),
    ];
    assert.deepEqual(situationBatch(anchor, more, [goal]), [anchor]);
    assert.deepEqual(situationBatch(other, [linked, anchor], [goal]), [other]);
    assert.equal(situationBatch(linked, [anchor], [{ ...goal, state: 'paused' }]), undefined);
    const duplicate = entry({ ...anchor.candidate, key: 'goal:2' });
    const groups = catchUpGroups([linked, anchor, duplicate], [goal, { ...goal, id: '2' }], checks);
    assert.equal(groups.length, 3);
    assert.ok(groups.every((g) => g.itemIds.length === 1));
    assert.equal(catchUpGroups([anchor, linked], [goal]).length, 2);
  });

  it('never revives reviewed, seen or already notified items or obscures unrelated alerts', () => {
    const { anchor, checks, linked, commitment } = fixture();
    linked.row.seen = true;
    commitment.row.reviewedDigest = commitment.row.digest;
    assert.deepEqual(catchUpGroups([anchor, linked, commitment], [goal], checks)[0].itemIds, [anchor.row.id]);
    linked.row.seen = false;
    linked.row.notified = now;
    assert.deepEqual(situationBatch(anchor, [linked, commitment], [goal]), [anchor]);
    anchor.row.seen = true;
    assert.equal(situationBatch(anchor, [linked], [goal]), undefined);
  });
});

describe('Consent-filtered behavior summaries', () => {
  const signal = (id: string, reason: Signal['reason']): Signal => ({
    ...personal,
    id,
    reason,
    source: 'learned',
    kind: 'commitment',
    at: now,
    expires: now + day,
    journal: true,
    ranked: true,
    reviewedAt: now,
  });
  for (const reason of [
    'behavior_snoozed',
    'behavior_dismissed',
    'behavior_resolved_early',
    'behavior_investigated',
  ] as const) {
    it('requires three independent observations for ' + reason, () => {
      const [a, b, c] = ['1', '2', '3'].map((id) => signal(id, reason));
      assert.deepEqual(summarizeFeedback([a, b, b, { ...c, projectId: 'different' }]), []);
      assert.deepEqual(summarizeFeedback([a, b, c, { ...c, reason: 'resolve', at: now + 1 }]), []);
      const summary = summarizeFeedback([a, b, c, c]);
      assert.equal(summary.length, 1);
      assert.match(summary[0], /3 commitment updates/);
      assert.doesNotMatch(summary[0], /undefined|you prefer/);
    });
  }
  it('keeps the explicit feedback threshold and ignores unsupported reasons', () => {
    assert.match(summarizeFeedback([signal('1', 'fewer'), signal('2', 'fewer')])[0], /2 commitment/);
    assert.deepEqual(
      summarizeFeedback(['1', '2', '3'].map((id) => signal(id, 'unknown' as Signal['reason']))),
      [],
    );
  });
});
