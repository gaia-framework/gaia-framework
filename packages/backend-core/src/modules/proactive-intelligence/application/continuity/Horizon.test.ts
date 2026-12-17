import { strict as assert } from 'node:assert';
import { personal, iso, day, defaults, type Candidate } from '../../domain/Insight.js';
import { defaultPolicy } from '../../domain/reliability/Policy.js';
import { durations } from '../../domain/reliability/Planning.js';
import { workCalendar, reserveWork } from '../../domain/reliability/WorkCalendar.js';
import { evaluateFeedback } from '../../domain/reliability/Evaluation.js';
import { emptyContinuity, type Goal, type Signal } from '../../domain/continuity/Continuity.js';
import type { Checks, Publication } from '../../domain/continuity/Tracking.js';
import { reference } from '../Selection.js';
import type { Account, Sources } from '../Ports.js';
import { update } from '../Inputs.js';
import { command } from './Contract.js';
import { compareScenario } from './Scenario.js';
import { defaultSchedule } from '../../domain/reliability/WorkSchedule.js';
import { outlooks, planInsight, workload } from './Horizon.js';
import { resolveSituations } from './Situations.js';

const now = Date.parse('2026-12-14T08:00:00Z');
const dayAt = (d: number, h: number) => Date.UTC(2026, 11, d, h);
const targetAt = iso(dayAt(18, 17));
const account: Account = {
  userId: 'owner',
  revision: 1,
  due: now,
  since: now - day,
  settings: {
    ...defaults(),
    enabled: true,
    sources: ['learned', 'calendar:chosen', 'github:demo', 'mail:work'],
    reliability: { ...defaultPolicy(), planning: true },
  },
};
const goal: Goal = {
  ...personal,
  id: 'one',
  title: 'Prepare a release',
  targetAt,
  state: 'active',
  changedAt: now,
  steps: [
    { label: 'Finish code', minutes: 480, done: false },
    { label: 'Run integration tests', minutes: 960, done: false },
  ],
};
const sources = (busy: { start: number; end: number }[] = [], incomplete = false) =>
  ({
    calendarWindow: async () => ({ busy, incomplete }),
  }) satisfies Pick<Sources, 'calendarWindow'>;
const read = (goals: Goal[], calendar = sources(), time = now) =>
  outlooks(account, personal, goals, [], new Map(), true, calendar, time);

function entry(key: string, kind: Candidate['kind'], extra?: string) {
  const message = {
    label: 'Test',
    source: 'learned',
    excerpt: 'Test evidence',
    observedAt: iso(now),
    messageId: 'same',
    conversationId: 'owner-chat',
  };
  const c: Candidate = {
    ...personal,
    key,
    title: key,
    summary: key,
    kind,
    classification: 'verified',
    urgent: false,
    evidence: [message],
    verifiedAt: iso(now),
    expiresAt: iso(now + day),
    actions: [],
    why: 'Test',
  };
  if (extra) c.evidence.push({ ...message, source: extra });
  return { candidate: c, row: reference(account, c, now) };
}
describe('long-range planning and linked evidence', () => {
  it('keeps linked commitments at their original deadline when previewing a target change', () => {
    const commitment = entry('release', 'commitment');
    const original = dayAt(14, 9) + 30 * 60_000;
    const moved = dayAt(14, 9) + 40 * 60_000;
    commitment.candidate.confirmedDueAt = iso(original);
    const release: Goal = {
      ...goal,
      targetAt: iso(original),
      steps: [{ label: 'Check build', minutes: 20, done: false }],
      links: [{
        fingerprint: commitment.row.fingerprint,
        sourceDigest: commitment.row.digest,
        kind: 'commitment',
        source: 'learned',
        excluded: false,
        at: now,
      }],
    };
    const jobs = workload([release], [commitment], account, undefined, false, new Map());
    assert.equal(jobs.length, 1);
    const snapshot = {
      now,
      jobs,
      end: now + day,
      zone: 'UTC',
      buffer: 0,
      ranked: [commitment],
      commitments: [commitment],
      fallbackMinutes: 30,
      priorities: [],
      estimates: new Map(),
      revision: 1,
      limitations: [],
      incomplete: false,
      cal: { selected: true, shifts: defaultSchedule(), zoneSupported: true, busy: [], incomplete: false },
    };
    const result = compareScenario(snapshot, goal.id, { type: 'target', targetAt: iso(moved) });
    assert.ok(result.current?.startBy);
    assert.equal(result.proposed?.status, 'behind');
    assert.match(result.assumption, /9:40 AM UTC/);
    assert.equal(snapshot.jobs.length, 1);
    assert.equal(snapshot.jobs[0].due, original);
    assert.equal(commitment.candidate.confirmedDueAt, iso(original));

    const separate = workload(
      [{ ...release, targetAt: iso(moved) }],
      [commitment],
      account,
      undefined,
      false,
      new Map(),
    );
    assert.equal(separate.length, 2);
    const aligned = compareScenario({ ...snapshot, jobs: separate }, goal.id, {
      type: 'target',
      targetAt: iso(original),
    });
    assert.equal(aligned.current?.status, 'behind');
    assert.equal(aligned.proposed?.startBy, result.current.startBy);
    assert.equal(separate.length, 2);
  });

  it('uses the same named zones for settings and working hours, never a raw offset', () => {
    for (const timeZone of [
      'UTC',
      'GMT',
      'Etc/UTC',
      'Etc/GMT+5',
      'America/New_York',
      'US/Eastern',
      'Asia/Kathmandu',
      ...Intl.supportedValuesOf('timeZone'),
    ]) {
      const change = { revision: 1, timeZone };
      assert.ok(update.safeParse(change).success, timeZone);
      assert.ok(command.safeParse({ ...change, action: 'settings' }).success, timeZone);
    }
    for (const timeZone of [
      'EST',
      '+05:30',
      '-0500',
      'Eastern Standard Time',
      'america/new_york',
      'America/Fake',
      '',
    ]) {
      const change = { revision: 1, timeZone };
      assert.equal(update.safeParse(change).success, false, timeZone);
      assert.equal(command.safeParse({ ...change, action: 'settings' }).success, false, timeZone);
    }
  });
  for (const timeZone of ['+05:30', 'Unknown/Old_Zone', 'america/new_york']) {
    it('keeps the saved target and pauses forecasts for an unsupported legacy zone ' + timeZone, async () => {
      const legacy = { ...account, settings: { ...account.settings, timeZone } };
      const plan = (await outlooks(legacy, personal, [goal], [], new Map(), true, sources(), now)).get(
        goal.id,
      )!;
      assert.equal(plan.status, 'uncertain');
      assert.match(plan.next, /Working hours/);
      assert.equal(plan.startBy, undefined);
      assert.equal(plan.targetAt, targetAt);
      assert.equal(planInsight(goal, plan, now), undefined);
    });
  }
  it('validates the whole weekly schedule before saving settings', () => {
    const change = (workSchedule: unknown) =>
      command.safeParse({ action: 'settings', revision: 0, workSchedule }).success;
    const sunday = { day: 7, start: '22:00', end: '05:00' };
    const monday = { day: 1, start: '05:00', end: '09:00' };
    assert.equal(change([sunday, monday]), true);
    assert.equal(change([{ ...sunday, end: '05:01' }, monday]), false);
    assert.equal(change([monday, monday]), false);
    assert.equal(change([{ ...monday, end: '9:00' }]), false);
    assert.equal(change([]), false);
    assert.equal(change(undefined), true);
  });
  it('recalculates across a booked Thursday and does not count overlapping meetings twice', async () => {
    const initial = (await read([goal])).get('one')!;
    assert.equal(initial.startBy, iso(dayAt(16, 9)));
    const full = sources([
      { start: dayAt(17, 9), end: dayAt(17, 17) },
      { start: dayAt(17, 10), end: dayAt(17, 11) },
    ]);
    const changed = (await read([goal], full)).get('one')!;
    assert.equal(changed.startBy, iso(dayAt(15, 9)));
    assert.equal(changed.milestones[0].finishAt, iso(dayAt(15, 17)));
    assert.equal(changed.milestones[1].finishAt, targetAt);
    assert.equal((await read([goal], full, dayAt(16, 9))).get('one')!.status, 'behind');
    assert.equal((await read([goal], sources([], true))).get('one')!.status, 'uncertain');
    assert.equal((await read([{ ...goal, targetAt: iso(now + 43 * day) }])).get('one')!.status, 'uncertain');
    assert.equal(
      (await read([{ ...goal, targetAt: iso(now + 43 * day) }], sources(), now + 3 * day)).get('one')!.status,
      'on_track',
    );
  });
  it('isolates personal calendars from projects, even on a matching goal', async () => {
    let probed = false;
    const selected = { ...personal, projectId: 'test' };
    const result = await outlooks(
      account,
      selected,
      [{ ...goal, ...selected }],
      [],
      new Map(),
      true,
      {
        ...sources(),
        calendarWindow: async () => {
          probed = true;
          throw new Error();
        },
      },
      now,
    );
    assert.equal(probed, false);
    assert.ok(result.get('one')?.risks.some((x) => x.includes('No calendar')));
  });
  it('keeps time stable across DST and avoids weekend work', () => {
    const free = workCalendar(
      Date.parse('2026-03-06T12:00Z'),
      Date.parse('2026-03-10T01:00Z'),
      'America/New_York',
      [],
      0,
    );
    const job = reserveWork(free, Date.parse('2026-03-10T01:00Z'), 960);
    assert.equal(iso(job!.start), '2026-03-06T14:00:00.000Z');
    assert.equal(iso(job!.finish), '2026-03-09T21:00:00.000Z');
    assert.equal(reserveWork(free, job!.finish, 1), undefined);
  });
  it('does not allocate the same capacity to two releases in any arrival order', async () => {
    const second = { ...goal, id: 'two' };
    const initial = await read([goal, second]);
    assert.deepEqual(await read([second, goal]), initial);
    assert.deepEqual([...initial.values()].map((v) => v.status).sort(), ['behind', 'on_track']);
  });
  it('protects a feasible noon target before reserving a full day for a later one', async () => {
    const earlier = {
      ...goal,
      id: 'early',
      targetAt: iso(dayAt(14, 12)),
      steps: [{ label: 'Morning work', minutes: 180, done: false }],
    };
    const later = {
      ...goal,
      id: 'late',
      targetAt: iso(dayAt(14, 17)),
      steps: [{ label: 'Day work', minutes: 480, done: false }],
    };
    const plans = await read([later, earlier]);
    assert.deepEqual(await read([earlier, later]), plans);
    assert.equal(plans.get('early')!.startBy, iso(dayAt(14, 9)));
    assert.equal(plans.get('late')!.status, 'behind');
    // A missed job must not consume the partial window available to another.
    const missed = { ...earlier, targetAt: iso(dayAt(14, 11)) };
    const fallback = await read([missed, later]);
    assert.equal(fallback.get('early')!.status, 'behind');
    assert.equal(fallback.get('late')!.startBy, iso(dayAt(14, 9)));
    // Leave both jobs as late as possible around the same booked hour.
    const short = { ...later, steps: [{ ...later.steps[0], minutes: 180 }] };
    const both = await read([short, earlier], sources([{ start: dayAt(14, 14), end: dayAt(14, 15) }]));
    assert.equal(both.get('early')!.startBy, iso(dayAt(14, 9)));
    assert.equal(both.get('late')!.startBy, iso(dayAt(14, 13)));
  });
  it('evaluates typed dependency checks even before the first inbox sync', async () => {
    const statuses = [
      ['pr gaia/example#12', 'github:demo'],
      ['release gaia/example 1.0.0', 'github:demo'],
      ['consumer gaia/example @gaia/sdk@1.0.0', 'github:demo'],
      ['npm @gaia/sdk@1.0.0', undefined],
    ] as const;
    for (const [label, source] of statuses) {
      const tracked = { ...goal, steps: [{ label, minutes: 60, done: false }, goal.steps[0]] };
      const forecast = async (checks: Checks, enabled = true, owner = account) =>
        (await outlooks(owner, personal, [tracked], [], checks, enabled, sources(), now)).get('one')!;
      const waiting = await forecast(new Map([[label, { done: false, source, detail: 'Pending' }]]));
      assert.equal(waiting.status, 'at_risk', label);
      assert.ok(waiting.risks.some((risk) => risk.includes('pending')));
      const unavailable = await forecast(new Map());
      assert.equal(unavailable.status, 'uncertain');
      assert.equal(planInsight(tracked, unavailable, now), undefined);
      const confirmed: Checks = new Map([[label, { done: true, source, detail: 'Confirmed' }]]);
      assert.equal((await forecast(confirmed)).milestones.length, 1);
      assert.equal((await forecast(confirmed, false)).milestones.length, 2);
      const disabled = { ...account, settings: { ...account.settings, categories: [] } };
      assert.equal((await forecast(confirmed, true, disabled)).milestones.length, 2);
      if (source) {
        const revoked = { ...account, settings: { ...account.settings, sources: [] } };
        const result = await forecast(confirmed, true, revoked);
        assert.equal(result.status, 'uncertain');
        assert.equal(result.milestones.length, 2);
      }
    }
  });
  it('only uses downstream compatibility failures from authorized dependency discovery', async () => {
    const label = 'npm @gaia/sdk@1.0.0';
    const target: Publication = { kind: 'npm', name: '@gaia/sdk', version: '1.0.0' };
    const tracked = { ...goal, steps: [{ label, done: false }, goal.steps[0]] };
    const checks: Checks = new Map([
      [
        label,
        {
          done: true,
          detail: 'Published',
          consumers: [
            {
              target,
              repository: 'gaia/example',
              manifest: 'package.json',
              declaration: '1.0.0',
              relation: 'pinned',
              compatibilityFailure: true,
              source: 'github:demo',
            },
          ],
        },
      ],
    ]);
    const forecast = async (discoverDependencies: boolean, grants = account.settings.sources) => {
      const owner = {
        ...account,
        continuity: { ...emptyContinuity(), backgroundInvestigations: true },
        settings: {
          ...account.settings,
          investigate: true,
          sources: grants,
          reliability: { ...defaultPolicy(), planning: true, discoverDependencies },
        },
      };
      return (await outlooks(owner, personal, [tracked], [], checks, true, sources(), now)).get('one')!;
    };
    assert.equal((await forecast(true)).status, 'at_risk');
    assert.equal((await forecast(false)).status, 'on_track');
    assert.equal((await forecast(true, ['github:other'])).status, 'on_track');
  });
  it('uses the median of distinct first-person working durations and honors explicit edits', async () => {
    const label = 'Run integration tests';
    const reports = [1, 2, 4].map((days, i) => ({
      id: String(i),
      quote: 'It took me ' + days + ' working days to run integration tests.',
      basis: 'episode' as const,
      observed: now - day,
      conversationId: 'chat',
      messageId: String(i),
    }));
    const estimate = durations(reports, now, now - 2 * day, true)(label);
    assert.deepEqual(estimate, { minutes: 960, samples: 3 });
    const overnight = [{ day: 7, start: '20:00', end: '02:00' }];
    assert.deepEqual(durations(reports, now, now - 2 * day, true, overnight)(label), {
      minutes: 720,
      samples: 3,
    });
    assert.equal(durations(reports, now, now - 2 * day, true)('Run tests'), undefined);
    assert.equal(durations(reports, now, now - 1, true)(label), undefined);
    const steps = [{ label, done: false }];
    const result = await outlooks(
      account,
      personal,
      [{ ...goal, steps }],
      [],
      new Map(),
      true,
      sources(),
      now,
      new Map([[label, estimate!]]),
    );
    assert.equal(result.get('one')!.milestones[0].minutes, 960);
    assert.ok(result.get('one')!.facts.some((f) => f.includes('3 matching reports')));
  });
  it('connects an explicitly linked commitment to a mail and PR reference without silently changing the target', async () => {
    const m = entry('delivery', 'commitment');
    const pr = entry('Dependency needs review', 'dependency', 'github:demo');
    const mail = entry('mail-date:one', 'follow_up', 'mail:work');
    pr.candidate.originatingCommitment = m.candidate.key;
    mail.candidate.originatingCommitment = m.candidate.key;
    mail.candidate.proposedDeadline = { date: 'Wednesday', receivedAt: now };
    const link = {
      fingerprint: m.row.fingerprint,
      source: 'learned',
      kind: m.candidate.kind,
      excluded: false,
      at: now,
    };
    const g = { ...goal, links: [link] };
    const items = [m, pr, mail];
    const plan = (await outlooks(account, personal, [g], items, new Map(), true, sources(), now)).get('one')!;
    assert.equal(plan.targetAt, targetAt);
    assert.equal(plan.status, 'at_risk');
    assert.equal(plan.evidenceIds.length, 3);
    assert.ok(plan.risks.some((x) => x.includes('mail thread')));
    const booked = sources([{ start: dayAt(15, 9), end: dayAt(15, 17) }]);
    const conditional = (await outlooks(account, personal, [g], items, new Map(), true, booked, now)).get(
      'one',
    )!;
    assert.equal(conditional.targetAt, targetAt);
    assert.ok(
      conditional.risks.some(
        (x) => x.includes('2026-12-16') && x.includes('960 working minutes') && x.includes('would not fit'),
      ),
    );
    const nightShift = {
      ...account,
      continuity: { ...emptyContinuity(), workSchedule: [{ day: 3, start: '22:00', end: '06:00' }] },
    };
    const byWednesday = (await outlooks(nightShift, personal, [g], items, new Map(), true, booked, now)).get(
      'one',
    )!;
    assert.equal(byWednesday.targetAt, targetAt);
    assert.ok(byWednesday.risks.some((x) => x.includes('120 working minutes')));
    const alternate = entry('mail-date:two', 'follow_up', 'mail:work');
    alternate.candidate.originatingCommitment = m.candidate.key;
    alternate.candidate.proposedDeadline = { date: '2026-12-17', receivedAt: now };
    const conflicting = (
      await outlooks(account, personal, [g], [...items, alternate], new Map(), true, booked, now)
    ).get('one')!;
    assert.ok(!conflicting.risks.some((x) => x.includes('working minutes')));
    assert.equal(resolveSituations(items, [g, { ...g, id: 'other' }], true).size, 0);
    assert.equal(resolveSituations(items, [g], false).size, 1);
    const excluded = { ...g, links: [link, { ...link, fingerprint: mail.row.fingerprint, excluded: true }] };
    assert.equal(resolveSituations(items, [excluded], true).has(mail), false);
    pr.candidate.originatingCommitment = 'another commitment on same message';
    assert.equal(resolveSituations(items, [g], true).has(pr), false);
    pr.candidate.originatingCommitment = m.candidate.key;
    pr.candidate.evidence[0].messageId = 'different';
    assert.equal(resolveSituations(items, [g], true).has(pr), false);
  });
});

describe('rolling reliability observations', () => {
  function signal(i: number, reason: Signal['reason'], age: number): Signal {
    return {
      ...personal,
      id: String(i),
      kind: 'commitment',
      source: 'memory',
      ranked: true,
      journal: false,
      reason,
      at: now - age * day,
      expires: now + (30 - age) * day,
    };
  }
  it('keeps weak evidence, explicit misses and expired feedback separate across two years', () => {
    const history: Signal[] = [];
    for (let i = 0; i < 730; i++) {
      const at = now + i * day;
      history.push(signal(i, 'outcome_useful', -i), signal(i + 1000, 'behavior_dismissed', -i));
      const r = evaluateFeedback(history, at);
      assert.equal(r.rated, Math.min(i + 1, 15));
      assert.equal(r.previousRated, Math.min(Math.max(i - 14, 0), 15));
      assert.equal(r.dismissed, r.rated);
      assert.equal(r.missed, 0);
    }
    const sparse = evaluateFeedback(
      [signal(0, 'outcome_missed', 1), signal(1, 'outcome_incorrect', 31)],
      now,
    );
    assert.equal(sparse.missed, 1);
    assert.equal(sparse.inaccurate, 0);
    assert.match(sparse.summary, /Too few/);
  });
  it('reports changes only with separate supported cohorts', () => {
    const data = Array.from({ length: 30 }, (_, i) =>
      signal(i, i < 15 ? 'outcome_useful' : 'outcome_bad_timing', i),
    );
    assert.match(evaluateFeedback(data, now).summary, /larger share/);
    assert.equal(evaluateFeedback(data, now).mistimed, 0);
    assert.equal(evaluateFeedback(data, now + 30 * day).rated, 0);
  });
});
