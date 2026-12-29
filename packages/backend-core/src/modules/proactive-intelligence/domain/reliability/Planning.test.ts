import { strict as assert } from 'node:assert';
import { defaults, iso, personal, type Candidate } from '../Insight.js';
import type { Statement } from '../MemoryRules.js';
import { estimateEffort, planDeadlines } from './Planning.js';
import { defaultPolicy } from './Policy.js';

const now = Date.parse('2027-01-04T15:00:00Z');
const at = (minutes: number) => iso(now + minutes * 60_000);
const policy = { ...defaultPolicy(), planning: true, effortMinutes: 35 };
const p = {
  ...defaults(),
  enabled: true,
  sources: ['learned', 'calendar:1', 'github:1'],
  reliability: policy,
};

function deadline(due = 60, summary = 'I will prepare release notes by 11 AM'): Candidate {
  return {
    ...personal,
    key: 'memory:one',
    title: 'Commitment',
    summary,
    kind: 'commitment',
    why: 'Tomorrow',
    classification: 'supported',
    urgent: false,
    expiresAt: at(due),
    verifiedAt: at(0),
    confirmedDueAt: at(due),
    actions: [],
    evidence: [{ observedAt: at(-1), label: 'Owner', excerpt: summary, source: 'learned' }],
  };
}

function meeting(start: number, end: number): Candidate {
  return {
    ...personal,
    key: 'calendar:' + start,
    title: 'Meeting',
    summary: 'Upcoming meeting',
    kind: 'meeting',
    why: 'Soon',
    classification: 'verified',
    urgent: false,
    verifiedAt: at(0),
    expiresAt: at(start),
    meetingEnd: at(end),
    actions: [],
    evidence: [{ observedAt: at(0), label: 'Work', excerpt: 'Private title', source: 'calendar:1' }],
  };
}

describe('Proactive deadline planning', () => {
  it('has no impact without opt-in and never changes ranking or creates new items', () => {
    const input = [deadline(), meeting(10, 55)];
    for (const settings of [
      { ...p, reliability: undefined },
      { ...p, reliability: defaultPolicy() },
      { ...p, paused: true },
    ])
      assert.equal(planDeadlines(input, settings, now, []), input);

    const output = planDeadlines(input, p, now, []);
    assert.equal(output.length, input.length);
    assert.equal(output[1], input[1]);
    const { planningNote, ...rest } = output[0];
    assert.match(planningNote!, /15 min remain/);
    assert.doesNotMatch(planningNote!, /Private title/);
    assert.deepEqual(rest, input[0]);
  });

  it('merges overlapping accepted bookings with travel buffers, clipping at now and the deadline', () => {
    const input = [deadline(), meeting(3, 10), meeting(20, 40), meeting(25, 38), meeting(50, 75)];
    const result = planDeadlines(input, { ...p, reliability: { ...policy, travelMinutes: 5 } }, now, []);
    assert.match(result[0].planningNote!, /10 min remain/);
    const exactFit = planDeadlines([deadline(), meeting(30, 55)], p, now, []);
    assert.equal(exactFit[0].planningNote, undefined);
  });

  it('replans competing blocks after a moved or cancelled booking without shifting a deadline', () => {
    const config = { ...p, reliability: { ...policy, effortMinutes: 30, predictiveAlerts: true } };
    const a = deadline(120, 'Review the design');
    const b = { ...deadline(130, 'Check materials'), key: 'memory:two' };
    const [first, second] = planDeadlines([a, b], config, now, []);
    assert.match(first.planningNote!, /4:10 PM/);
    assert.match(second.planningNote!, /4:40 PM/);
    const earlier = planDeadlines([a, b, meeting(80, 130)], config, now, []);
    assert.match(earlier[0].planningNote!, /3:20 PM/);
    assert.equal(earlier[0].confirmedDueAt, first.confirmedDueAt);
    assert.deepEqual(planDeadlines([b, a], config, now, []), [second, first]);
  });

  it('finds the latest uninterrupted start instead of adding disconnected minutes', () => {
    // Now is 10 AM in New York. The meeting occupies 1–3:45 PM before a 4 PM deadline.
    const settings = {
      ...p,
      timeZone: 'America/New_York',
      reliability: { ...policy, effortMinutes: 45, predictiveAlerts: true },
    };
    const input = [deadline(360), meeting(180, 345)];
    const [planned] = planDeadlines(input, settings, now, []);
    assert.match(planned.planningNote!, /12:15 PM EST for 45 uninterrupted minutes/);
    assert.doesNotMatch(planned.planningNote!, /Private title/);
    assert.equal(planned.confirmedDueAt, at(360));
    assert.equal(planned.urgent, false);
    const buffered = { ...settings, reliability: { ...settings.reliability, travelMinutes: 15 } };
    assert.match(planDeadlines(input, buffered, now, [])[0].planningNote!, /12:00 PM EST/);
    const conflict = planDeadlines([deadline(80), meeting(30, 50)], settings, now, []);
    assert.match(conflict[0].planningNote!, /No uninterrupted 45-minute window remains/);
    assert.match(conflict[0].planningNote!, /longest known opening is 30 min/);
  });

  it('does not plan around hidden or unrelated events, and never infers a due time', () => {
    const settings = { ...p, reliability: { ...policy, predictiveAlerts: true } };
    const input = [
      deadline(),
      { ...meeting(5, 59), projectId: 'other' },
      { ...meeting(1, 58), historical: true },
      { ...meeting(4, 56), classification: 'suggestion' as const },
      { ...deadline(30), confirmedDueAt: undefined },
    ];
    const planned = planDeadlines(input, settings, now, []);
    assert.match(planned[0].planningNote!, /3:25 PM UTC/);
    assert.equal(planned[4].planningNote, undefined);
    assert.equal(planDeadlines(input, p, now, [])[0].planningNote, undefined);
  });

  it('does not overstate pressure from stale meetings, inferred deadlines or another destination', () => {
    const block = meeting(2, 59);
    const input: Candidate[] = [
      deadline(),
      meeting(3, 1),
      meeting(60, 80),
      { ...block, projectId: 'other' },
      { ...block, assistantId: 'another' },
      { ...block, classification: 'suggestion' },
      { ...block, verifiedAt: at(1) },
      { ...block, historical: true },
      { ...deadline(5), confirmedDueAt: undefined },
      { ...deadline(5), historical: true },
    ];
    assert.ok(planDeadlines(input, p, now, []).every((item) => !item.planningNote));
    assert.equal(
      planDeadlines([deadline(), block], { ...p, categories: ['commitment'] }, now, [])[0].planningNote,
      undefined,
    );
  });

  it('counts commitments due at or before the same deadline once and ignores later ones', () => {
    const input = [
      deadline(),
      deadline(90, 'Create the PR'),
      deadline(60, 'Finish the proposal'),
      deadline(),
    ];
    const result = planDeadlines(input, p, now, []);
    assert.match(result[0].planningNote!, /2 commitments due by then may need 70 min/);
    assert.equal(result[0].planningNote, result[2].planningNote);
    assert.match(result[1].planningNote!, /3 commitments due by then may need 105 min/);
  });

  it('uses a median only for independent past reports of the exact activity', () => {
    const episode = (minutes: number, id: string): Statement => ({
      id,
      basis: 'episode',
      quote: 'It took me ' + minutes + ' minutes to prepare release notes.',
      observed: now - 90_000,
      conversationId: 'c',
      messageId: id,
    });
    const history: Statement[] = [
      episode(75, '1'),
      episode(70, '2'),
      episode(70, '2'),
      { ...episode(160, '4'), observed: now + 60_000 },
      { ...episode(170, '5'), basis: 'fact' },
    ];
    assert.equal(estimateEffort(history, now, personal, 0)(deadline()).effortHistory, undefined);
    const samples = [...history, episode(5, '3')];
    const estimate = estimateEffort(samples, now, personal, 0);
    for (const opening of ["I'll", 'I’ll']) {
      assert.deepEqual(
        estimate(deadline(60, `${opening} prepare release notes by 11 AM`)).effortHistory,
        estimate(deadline()).effortHistory,
      );
    }
    assert.equal(
      estimate(deadline(10, 'I will prepare release notes on GitHub by 10 AM')).effortHistory,
      undefined,
    );
    assert.equal(
      estimate(deadline(10, 'I will prepare release notes at work today at 2 PM')).effortHistory,
      undefined,
    );
    assert.equal(estimate({ ...deadline(), projectId: 'other' }).effortHistory, undefined);
    assert.equal(estimate({ ...deadline(), assistantId: 'another' }).effortHistory, undefined);
    assert.equal(estimateEffort(samples, now, personal, now - 1_000)(deadline()).effortHistory, undefined);
    assert.equal(
      estimate(deadline(10, 'I will prepare release notes templates by 10')).effortHistory,
      undefined,
    );
    const result = planDeadlines([estimate(deadline())], p, now, []);
    assert.match(result[0].planningNote!, /median of 70 min from 3 past reports/);
  });

  it('requires a visible investigated dependency and a matching active goal in this destination', () => {
    const goal = {
      ...personal,
      id: 'one',
      title: 'Release notes',
      changedAt: now,
      steps: [],
      state: 'active' as const,
    };
    const item: Candidate = {
      ...deadline(),
      key: 'goal:one',
      kind: 'dependency',
      investigation: '1. Review checks',
      summary: 'Next step: Review checks',
      evidence: [{ observedAt: at(0), label: 'CI', excerpt: 'Waiting', source: 'github:1' }],
    };
    const enabled = { ...p, investigate: true };
    assert.equal(planDeadlines([deadline(), item], p, now, [goal])[0].planningNote, undefined);
    assert.equal(planDeadlines([deadline()], enabled, now, [goal])[0].planningNote, undefined);
    assert.equal(
      planDeadlines([deadline(), item], enabled, now, [{ ...goal, state: 'paused' }])[0].planningNote,
      undefined,
    );
    assert.match(planDeadlines([deadline(), item], enabled, now, [goal])[0].planningNote!, /open step/);
    const decision = { fingerprint: 'one', source: 'learned', kind: 'commitment' as const, at: now };
    const plan = (excluded: boolean) =>
      planDeadlines(
        [deadline(), item],
        enabled,
        now,
        [{ ...goal, links: [{ ...decision, excluded }] }],
        () => 'one',
      )[0].planningNote;
    assert.equal(plan(true), undefined);
    assert.match(plan(false)!, /goal you linked/);
  });
});
