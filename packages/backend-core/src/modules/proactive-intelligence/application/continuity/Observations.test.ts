import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { emptyContinuity, type Goal } from '../../domain/continuity/Continuity.js';
import { defaults, iso, personal, type Candidate } from '../../domain/Insight.js';
import { defaultPolicy } from '../../domain/reliability/Policy.js';
import { reference } from '../Selection.js';
import type { InsightService } from '../InsightService.js';
import { findings } from './Investigation.js';
import { changeLink } from './SituationBoard.js';
import { proposalEvidence } from './ContinuityService.js';
import { briefing } from './Conversation.js';
import { observeSituations } from './Observations.js';

const now = Date.parse('2027-01-04T15:00Z');
const at = (minutes: number) => iso(now + minutes * 60_000);
function setup(count: number) {
  const goal: Goal = {
    ...personal,
    id: randomUUID(),
    title: 'Prepare notes',
    state: 'active',
    steps: [],
    changedAt: now,
  };
  const continuity = { ...emptyContinuity(), goals: [goal] };
  const settings = {
    ...defaults(),
    enabled: true,
    shadow: false,
    sources: ['learned'],
    reliability: { ...defaultPolicy(), planning: true, predictiveAlerts: false, effortMinutes: 30 },
  };
  const account = { userId: 'one', settings, since: now, revision: 1, due: now, continuity };
  const deadline: Candidate = {
    ...personal,
    key: 'notes',
    title: 'Commitment',
    kind: 'commitment',
    classification: 'supported',
    summary: 'Prepare notes',
    urgent: false,
    actions: [],
    why: 'Due soon',
    expiresAt: at(60),
    verifiedAt: at(0),
    confirmedDueAt: at(60),
    evidence: [{ source: 'learned', label: 'Owner', observedAt: at(0), excerpt: 'Notes' }],
  };
  const candidates: Candidate[] = Array.from({ length: count }, (_, i) => ({
    ...deadline,
    key: 'notes:' + i,
  }));
  const anchor: Candidate = {
    ...deadline,
    key: 'goal:' + goal.id,
    kind: 'dependency',
    confirmedDueAt: undefined,
  };
  goal.links = candidates.map((c) => ({
    at: now,
    kind: c.kind,
    source: 'learned',
    excluded: false,
    fingerprint: reference(account, c, now).fingerprint,
  }));
  const scan = (minutes: number, items: Candidate[] = [...candidates, anchor]) => {
    const time = now + minutes * 60_000;
    const rows = items.map((c) => reference(account, c, time));
    return observeSituations(
      continuity,
      settings,
      personal,
      rows,
      new Map(rows.map((r, i) => [r.digest, items[i]])),
      time,
    );
  };
  return { goal, settings, scan, candidates, account, continuity };
}

describe('Durable situation baselines', () => {
  it('does not cycle when a milestone accompanies 64 independent choices', () => {
    const { scan, goal } = setup(64);
    assert.equal(scan(0), true);
    const before = structuredClone(goal.observations);
    assert.equal(before?.length, 65);
    for (const minutes of [1, 2, 3]) assert.equal(scan(minutes), false);
    assert.deepEqual(goal.observations, before);
  });
  it('uses a new baseline on opt-in, treats an exact fit as feasible and detects recovery', () => {
    const { scan, settings, goal, candidates } = setup(1);
    scan(0, candidates);
    settings.reliability.predictiveAlerts = true;
    assert.equal(scan(1, candidates), true);
    assert.equal(goal.observations?.length, 1);
    assert.equal(scan(30, candidates), false);
    assert.equal(scan(31, candidates), true);
    assert.equal(goal.observations?.[0].event, 'blocked');
    settings.reliability.effortMinutes = 15;
    assert.equal(scan(32, candidates), true);
    assert.equal(goal.observations?.[0].event, 'recovered');
    settings.reliability.predictiveAlerts = false;
    assert.equal(scan(33, candidates), true);
    assert.equal(goal.observations?.[0].window, undefined);
    assert.equal(scan(34, candidates), false);
  });
  it('keeps exclusions during an outage without filling the manual link allowance', () => {
    const { goal, continuity, candidates, account } = setup(64);
    goal.links![0].excluded = true;
    const candidate = { ...candidates[0], key: 'new' };
    const row = reference(account, candidate, now);
    const change = changeLink(
      continuity,
      personal,
      { action: 'situation_link', revision: 1, id: goal.id, itemId: row.id, decision: 'confirm' },
      [{ row, candidate }],
      now,
      false,
    );
    assert.equal(change.next.goals[0].links?.length, 65);
    assert(change.next.goals[0].links?.[0].excluded);
    assert.equal(change.expectedItem.id, row.id);
  });
  it('associates only reviewed journal support for the proposal in question', () => {
    const signals = ['one', 'two', 'other'].map((id) => ({
      ...personal,
      id,
      kind: 'commitment' as const,
      source: 'learned',
      reason: 'outcome_bad_timing' as const,
      at: now,
      expires: now + 1000,
      journal: true,
      ranked: true,
      reviewedAt: now,
    }));
    assert.equal(proposalEvidence(signals, ['one', 'gone'], 'Original'), 'Original');
    assert.match(proposalEvidence(signals, ['one', 'two'])!, /Adaptive Identity .*2 commitment/);
    assert.equal(proposalEvidence(signals, undefined), undefined);
  });
  it('retains only a hash of revised findings and does not resurface unchanged comparisons', () => {
    const { scan, goal, candidates, continuity, settings } = setup(1);
    continuity.backgroundInvestigations = true;
    settings.investigate = true;
    candidates[0].investigation = 'First comparison';
    scan(0, candidates);
    candidates[0].investigation = 'Changed sample';
    assert.equal(scan(1, candidates), true);
    assert.equal(scan(2, candidates), false);
    assert.equal(goal.observations?.[0].event, 'findings');
    assert(!JSON.stringify(goal).includes('Changed sample'));
  });

  it('compares already-linked incidents without inferring a cause from timing alone', () => {
    const {
      account,
      candidates: [base],
    } = setup(1);
    const entry = (candidate: Candidate) => ({ row: reference(account, candidate, now), candidate });
    const check = entry({
      ...base,
      key: 'check',
      kind: 'dependency',
      classification: 'verified',
      evidence: [
        { ...base.evidence[0], source: 'github:one', excerpt: 'CI failed · Head ' + 'a'.repeat(40) },
      ],
    });
    const incident = entry({ ...base, key: 'incident', kind: 'device', classification: 'verified' });
    const notes = () => findings(undefined, [check, incident]);
    assert.match(notes(), /device error.*shared cause is unverified/);
    incident.candidate.evidence[0].observedAt = at(-44);
    assert.equal(notes(), '');
    incident.candidate.evidence[0].observedAt = at(-2);
    incident.candidate.projectId = randomUUID();
    assert.equal(notes(), '');
  });

  it('filters by trusted links before limiting the conversation to eight results', async () => {
    const id = randomUUID();
    const links = Array.from({ length: 9 }, (_, index) => ({
      itemId: String(index),
      relationship: 'confirmed',
    }));
    const service = {
      continuity: { read: async () => ({ revision: 1, goals: [{ id, steps: [] }], situations: [{ id, links, history: [] }] }) },
      review: {
        catchUp: async () => ({
          items: [
            { id: '8', title: 'Updated' },
            { id: '9', title: 'Another goal' },
          ],
        }),
      },
    } as unknown as InsightService;
    const answer = await briefing(service, 'one', personal, { focus: 'changes', goalId: id });
    assert('updates' in answer && answer.updates);
    assert.deepEqual(
      answer.updates.map((item) => item.id),
      ['8'],
    );
  });
});
