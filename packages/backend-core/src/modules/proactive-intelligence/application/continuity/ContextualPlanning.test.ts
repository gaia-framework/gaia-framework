import { strict as assert } from 'node:assert';
import { personal, iso, day } from '../../domain/Insight.js';
import { defaultSchedule } from '../../domain/reliability/WorkSchedule.js';
import type { Work } from './Horizon.js';
import { minute, type Snapshot } from './PlanningSnapshot.js';
import { compareScenario } from './Scenario.js';
import type { InsightService } from '../InsightService.js';
import { reviewEvidence } from './ReviewEvidence.js';
import { reviewSituations } from './Conversation.js';
import { nextAction } from './NextAction.js';
import { nextResponse, comparison, nextRequest, compareRequest } from './PlanningContract.js';

const now = Date.parse('2026-12-14T09:15:09Z');
const at = (minutes: number) => now + minutes * minute;
const id = 'b8aa4acb-6bb4-4c48-a219-8c96373f14ad';
const second = 'e60520ca-be91-4566-9e33-83dbc9b0c69e';

function work(key = id, minutes = 12, due = 200): Work {
  const label = 'Review package compatibility';
  return {
    id: key,
    steps: [{ label, minutes }],
    positions: [0],
    linked: [],
    due: at(due),
    goal: {
      id: key,
      ...personal,
      state: 'active',
      changedAt: now,
      title: 'Prepare the release',
      targetAt: iso(at(due)),
      steps: [{ label, minutes, done: false }],
    },
  };
}

function input(...jobs: Work[]): Snapshot {
  return {
    now,
    jobs,
    commitments: [],
    fallbackMinutes: 30,
    end: now + day,
    zone: 'UTC',
    buffer: 0,
    ranked: [],
    priorities: [],
    estimates: new Map(),
    revision: 8,
    limitations: [],
    incomplete: false,
    cal: { selected: true, shifts: defaultSchedule(), zoneSupported: true, busy: [], incomplete: false },
  };
}

const next = (s: Snapshot, minutes: number, goalId?: string) =>
  nextResponse.parse(nextAction(s, { availableMinutes: minutes, goalId }));

describe('Contextual planning', () => {
  it('uses the uninterrupted window, including seconds, with either form of budget', () => {
    const s = input(work());
    s.cal.busy.push({ start: at(10), end: at(20) });
    assert.equal(next(s, 30).availableMinutes, 10);
    assert.equal(next(s, 30).status, 'no_fit');
    s.cal.busy[0].start = at(12);
    assert.equal(next(s, 30).recommendation?.estimatedMinutes, 12);
    assert.equal(nextAction(s, { availableUntil: iso(at(11)) }).status, 'no_fit');
    assert.throws(() => nextAction(s, { availableUntil: iso(now) }));
    assert.throws(() => nextAction(s, { availableMinutes: 15, availableUntil: iso(at(15)) }));
  });

  it('never overcommits a budget or combines disconnected intervals, over 720 simulated starts', () => {
    const s = input(work());
    for (let trial = 0; trial < 720; trial++) {
      s.now = now + (trial % 60) * 1000;
      const available = trial % 24;
      const duration = (trial % 18) + 1;
      s.cal.busy = [{ start: s.now + available * minute, end: s.now + (available + 1) * minute }];
      const result = next(s, duration);
      assert.equal(result.availableMinutes, Math.min(available, duration));
      assert.equal(!!result.recommendation, available >= 12 && duration >= 12);
    }
  });

  it('preserves a feasible earlier deadline even for an explicitly focused goal', () => {
    const s = input(work(id, 14, 15), work(second, 5));
    s.jobs[1].goal!.title = 'Windows release';
    s.priorities = ['Windows'];
    assert.equal(nextAction(s, { goalId: second, availableMinutes: 5 }).status, 'no_fit');
    assert.equal(next(s, 20).recommendation?.goalId, id);
  });

  it('abstains on gaps, pending dependencies, stale or missing calendar coverage', () => {
    const s = input(work());
    s.incomplete = true;
    assert.equal(next(s, 20).recommendation, undefined);
    s.incomplete = false;
    s.cal.incomplete = true;
    assert.equal(next(s, 20).status, 'uncertain');
    s.cal.incomplete = false;
    s.jobs[0].dependency = 'pending';
    assert.equal(next(s, 20).status, 'no_fit');
    s.jobs[0].dependency = undefined;
    delete s.jobs[0].goal!.steps[0].minutes;
    assert.equal(next(s, 20).status, 'recommended');
    assert.equal(next(s, 20).recommendation?.estimateSource, 'default');
    s.estimates.set(s.jobs[0].steps[0].label, { minutes: 12, samples: 4 });
    assert.equal(next(s, 20).recommendation?.estimateSource, 'history');
  });

  it('compares independent copies, never leaks an assumed completion or time into the baseline', () => {
    const s = input(work(), work(second, 20, 320));
    const original = structuredClone(s);
    const compare = (scenario: Parameters<typeof compareScenario>[2]) =>
      comparison.parse(compareScenario(s, id, scenario));
    const effort = compare({ type: 'effort', step: 1, minutes: 120 });
    assert.equal(effort.current?.milestones[0].minutes, 12);
    assert.equal(effort.proposed?.milestones[0].minutes, 120);
    assert.notEqual(effort.proposed?.startBy, effort.current?.startBy);
    assert.equal(compare({ type: 'target', targetAt: iso(at(5)) }).proposed?.startBy, undefined);
    assert.equal(
      compare({ type: 'busy', startAt: iso(now), endAt: iso(at(210)) }).proposed?.startBy,
      undefined,
    );
    assert.equal(compare({ type: 'delay_start', startAt: iso(at(195)) }).proposed?.startBy, undefined);
    assert.ok(compare({ type: 'prioritize', beforeGoalId: second }).proposed?.startBy);
    assert.deepEqual(s, original);
    assert.throws(() => compare({ type: 'dependency', availableAt: iso(at(195)) }));
    s.jobs[0].dependency = 'pending';
    assert.equal(compare({ type: 'dependency', availableAt: iso(at(195)) }).proposed?.startBy, undefined);
    assert.equal(s.jobs[0].dependency, 'pending');
  });

  it('states the actual reason for a near-term risk separately from calendar facts', () => {
    const s = input(work());
    s.cal.busy.push({ start: at(20), end: at(25) });
    const { current } = compareScenario(s, id, { type: 'delay_start', startAt: iso(at(195)) });
    assert.equal(current?.status, 'at_risk');
    assert.match(current.risks[0], /less than 24 hours/);
    assert.ok(current.facts.includes('1 busy calendar block before the target.'));
  });

  it('uses explicit priorities for equal deadlines even on manual goals without an inbox item', () => {
    const windows = work(second);
    windows.goal!.title = 'Windows release';
    const s = input(work(), windows);
    s.priorities = ['Windows'];
    assert.equal(next(s, 20).recommendation?.goalId, second);
  });

  it('breaks ties by preference and duration when only one goal can fit by the shared deadline', () => {
    const s = input(work(id, 30, 60), work(second, 45, 60));
    s.jobs[1].goal!.title = 'Windows release';
    s.priorities = ['Windows'];
    assert.equal(next(s, 60).recommendation?.goalId, second);
    assert.equal(next(s, 60, second).recommendation?.goalId, second);
    assert.equal(next(input(work(id, 45, 60), work(second, 30, 60)), 60).recommendation?.goalId, second);
  });

  it('does not charge a second estimate for a hypothetically cleared tracked step', () => {
    const job = work(id, 10, 61);
    job.dependency = 'pending';
    job.positions = [0, 1];
    const wait = { label: 'npm test@1.0.0', minutes: 30 };
    job.steps.unshift(wait);
    job.goal!.steps.unshift({ ...wait, done: false });
    const result = compareScenario(input(job), id, { type: 'dependency', availableAt: iso(at(50)) });
    assert.equal(result.current?.milestones.length, 2);
    assert.equal(result.proposed?.milestones.length, 1);
    assert.ok(result.proposed?.startBy);
    assert.equal(job.dependency, 'pending');
  });

  it('moves flexible work earlier without moving the selected start before its constraint', () => {
    const s = input(work(id, 30, 61), work(second, 30, 66));
    const result = compareScenario(s, id, { type: 'delay_start', startAt: iso(at(30)) });
    assert.ok(result.proposed?.startBy);
    assert.ok(Date.parse(result.proposed.startBy) >= at(30));
    assert.equal(result.affected[0].goalId, second);
  });

  it('releases time for other goals when a delayed start makes the selected deadline impossible', () => {
    const s = input(work(id, 60, 61), work(second, 45, 91));
    const delayed = compareScenario(s, id, { type: 'delay_start', startAt: iso(at(30)) });
    assert.ok(delayed.current?.startBy);
    assert.equal(delayed.proposed?.status, 'behind');
    assert.equal(delayed.proposed?.startBy, undefined);
    assert.equal(delayed.affected[0]?.goalId, second);
    const longer = compareScenario(s, id, { type: 'effort', step: 1, minutes: 61 });
    assert.deepEqual(delayed.affected, longer.affected);
  });

  it('reconsiders competing work after a late dependency clearance without displacing earlier deadlines', () => {
    const urgent = work('6cccb36e-6c3b-4390-ac00-3595133bc4f9', 20, 21);
    const job = work(id, 40, 71);
    const wait = { label: 'npm test@1.0.0', minutes: 10 };
    job.dependency = 'pending';
    job.positions = [0, 1];
    job.steps.unshift(wait);
    job.goal!.steps.unshift({ ...wait, done: false });
    const s = input(job, work(second, 45, 96), urgent);
    const original = structuredClone(s);
    const late = compareScenario(s, id, { type: 'dependency', availableAt: iso(at(35)) });
    assert.equal(late.proposed?.status, 'behind');
    assert.deepEqual(
      late.affected.map((change) => change.goalId),
      [second],
    );
    const early = compareScenario(s, id, { type: 'dependency', availableAt: iso(at(25)) });
    assert.ok(early.proposed?.startBy);
    assert.deepEqual(early.affected, []);
    assert.deepEqual(s, original);
  });

  it('keeps the ordinary forecast horizon when another commitment falls after the last goal', () => {
    const item = work(second, 30, 66);
    delete item.goal;
    const result = compareScenario(input(work(id, 30, 61), item), id, {
      type: 'effort',
      step: 1,
      minutes: 30,
    });
    assert.equal(result.current?.startBy, result.proposed?.startBy);
    assert.ok(Date.parse(result.current!.startBy!) >= at(30));
  });

  it('coordinates a Monday release review before a meeting and shows the cost of postponing', () => {
    const framework = work(id, 45, 120);
    const android = work(second, 12, 40);
    const windows = work('6cccb36e-6c3b-4390-ac00-3595133bc4f9', 10, 180);
    const example = work('9c94f372-17f5-44de-bfa4-c0ac477b4dfe', 15, 30);
    framework.goal!.title = 'Framework release';
    android.goal!.title = 'Review Android compatibility';
    windows.goal!.title = 'Windows packaging';
    example.goal!.title = 'Update example application';
    example.dependency = 'pending';
    windows.dependency = 'unavailable';
    const s = input(framework, android, windows, example);
    s.cal.busy.push({ start: at(20), end: at(75) });
    // Leave space for a blocked earlier deadline until it is rescheduled.
    assert.equal(next(s, 60).status, 'no_fit');
    example.due = at(210);
    example.goal!.targetAt = iso(example.due);
    const before = structuredClone(s);
    const suggestion = next(s, 60);
    assert.equal(suggestion.availableMinutes, 20);
    assert.equal(suggestion.recommendation?.goalId, android.id);
    const alternative = compareScenario(s, id, { type: 'target', targetAt: iso(at(1440)) });
    assert.notEqual(alternative.current?.startBy, alternative.proposed?.startBy);
    assert.deepEqual(s, before);
  });

  it('rejects out-of-range dates, missing targets, unknown fields and invalid steps', () => {
    const s = input(work());
    assert.throws(() => compareScenario(s, id, { type: 'target', targetAt: iso(now + 43 * day) }));
    assert.throws(() => compareScenario(s, second, { type: 'effort', step: 1, minutes: 30 }));
    assert.throws(() => compareScenario(s, id, { type: 'effort', step: 2, minutes: 30 }));
    assert.throws(() => compareScenario(s, id, { type: 'busy', startAt: iso(at(2)), endAt: iso(at(1)) }));
    assert.throws(() => nextRequest.parse({ availableMinutes: 1 }));
    assert.throws(() =>
      compareRequest.parse({
        revision: 1,
        goalId: id,
        scenario: { type: 'target', targetAt: iso(now), save: true },
      }),
    );
  });
});

describe('Conversational planning references', () => {
  const request = { focus: 'scenario', scenario: { type: 'effort', step: 1, minutes: 45 } };
  const release = { label: 'release demo/app v1.0.2', done: true, detail: 'GitHub release published.' };
  const goal = work().goal!;
  const one = { ...goal, steps: [...goal.steps, release] };
  const call = async (args: object, duplicate = false) => {
    const service = {
      continuity: {
        read: async () => ({
          revision: 5,
          goals: duplicate ? [one, { ...one, id: second }] : [one],
          situations: [{ id: one.id, links: [] }],
        }),
        planning: async (user: string, scope: unknown, input: object) => {
          assert.equal(user, 'owner');
          assert.equal(scope, personal);
          return { calculated: input };
        },
      },
    } as unknown as InsightService;
    return reviewSituations(service, 'owner', personal, args);
  };

  it('resolves an exact scoped title without making the user supply a UUID', async () => {
    assert.deepEqual(await call({ ...request, goalTitle: one.title }), {
      calculated: { goalId: id, revision: 5, scenario: request.scenario },
    });
  });

  it('resolves a complete goal title with surrounding question words only when unambiguous', async () => {
    for (const title of ['current ' + one.title, 'my current ' + one.title + ' goal', 'the ' + one.title]) {
      const answer = await call({ ...request, goalTitle: title });
      assert.deepEqual(answer, { calculated: { goalId: id, revision: 5, scenario: request.scenario } });
      const ambiguous = await call({ ...request, goalTitle: title }, true);
      assert.ok('goals' in ambiguous);
    }
    const partial = await call({ ...request, goalTitle: 'current release' });
    assert.ok('goals' in partial);
  });

  it('answers a spoken milestone clarification by title without guessing a change', async () => {
    const answer = await call({ focus: 'scenario', goalTitle: one.title.toUpperCase() });
    assert.ok('steps' in answer && answer.steps);
    assert.equal(answer.steps[0].minutes, goal.steps[0].minutes);
    assert.equal(answer.goalId, one.id);
    assert.deepEqual(answer.steps[1], release);
    assert.ok(!('calculated' in answer));
  });

  it('returns milestone proof for risk reviews and focused questions and limits ordinary goal reviews to tracked evidence', async () => {
    for (const query of [{ focus: 'blockers' }, { focus: 'waiting', goalId: id }]) {
      const answer = await call(query);
      assert.ok('situations' in answer && answer.situations);
      assert.deepEqual(answer.situations[0].steps?.[1], release);
    }
    const general = await call({ focus: 'waiting' });
    assert.ok('situations' in general && general.situations);
    assert.deepEqual(general.situations[0].steps, [release]);
  });

  it('carries only confirmed tracked releases into a spoken follow-up', () => {
    const steps = [
      { label: 'Call the team', done: true, detail: 'manual' },
      { ...release, done: false, label: 'release demo/unknown v1' },
      { ...release, label: 'release demo/private v2', detail: '' },
    ];
    assert.equal(reviewEvidence({ situations: [{ steps }] }), undefined);
    assert.equal(reviewEvidence({ steps: [{ ...release, done: 'false' }] }), undefined);
    const direct = reviewEvidence({ steps: [...steps, release] });
    assert.equal(direct, 'Published on GitHub. This does not verify CI results. demo/app@v1.0.2');
    assert.equal(reviewEvidence({ situations: [{ steps: [release, release] }] }), direct);
  });

  it('does not guess from a substring, ambiguous name or missing title', async () => {
    const ambiguous = await call({ ...request, goalTitle: one.title }, true);
    assert.ok('goals' in ambiguous && ambiguous.goals?.length === 2);
    assert.deepEqual(ambiguous.requestedChange, request.scenario);
    const partial = await call({ ...request, goalTitle: 'release' });
    assert.ok('goals' in partial && !('calculated' in partial));
    const missing = await call(request);
    assert.ok('goals' in missing && missing.revision === 5);
  });

  it('handles discovery plus a time constraint as a budget question', async () => {
    for (const focus of ['waiting', 'priorities', 'scenario']) {
      const actual = await call({ focus, availableMinutes: 15 });
      assert.deepEqual(actual, {
        calculated: { availableMinutes: 15, revision: undefined, availableUntil: undefined, goalId: undefined },
      });
    }
    const mixed = await call({ ...request, availableMinutes: 15 });
    assert.ok('currentScheduleOnly' in mixed && mixed.currentScheduleOnly);
    assert.equal(mixed.comparisonCalculated, false);
    assert.deepEqual(mixed.currentScheduleOnly, await call({ focus: 'priorities', availableMinutes: 15 }));
    const targeted = await call({ ...request, goalTitle: one.title, availableMinutes: 15 });
    assert.ok('needs' in targeted && !('currentScheduleOnly' in targeted));
    const unrelated = await call({ focus: 'changes', availableMinutes: 15 });
    assert.ok('needs' in unrelated && !('calculated' in unrelated));
  });
});
