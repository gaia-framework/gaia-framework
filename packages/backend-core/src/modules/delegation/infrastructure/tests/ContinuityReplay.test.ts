import assert from 'node:assert/strict';
import { WorkMatches, type Candidate } from '../../../activity/application/WorkMatches.js';
import { outcomeAdvice } from '../../application/continuity/OutcomeAdvice.js';
import { successful } from '../../application/continuity/Learning.js';
import { measure, reconsiderOnSave, recommend } from '../../application/continuity/Assistance.js';
import type { Store } from '../../application/Ports.js';
import { time, type Assignment } from '../../domain/Assignment.js';

const day = 86_400_000;
const origin = Date.UTC(2027, 0, 1);
const caps = {
  mode: 'execute' as const,
  enabled: true,
  context: false,
  maxSteps: 16,
  planning: { enabled: true, maxReplans: 3, shadow: false },
};
const storage = {
  planning: async () => ({ autoReplan: true, maxReplans: 3, suggestPlans: true, suggestRoutines: true }),
} as unknown as Store;
const cases = ['verified', 'confirmed', 'failed', 'reversed', 'corrected', 'uncertain'] as const;
type Outcome = (typeof cases)[number];

function record(outcome: Outcome, date: string, id: string): Assignment {
  const status = outcome === 'failed' ? 'failed' : outcome === 'uncertain' ? 'uncertain' : 'completed';
  return {
    id,
    permission: 'track',
    revision: 5,
    createdAt: date,
    updatedAt: date,
    expiresAt: time(Date.parse(date) + day),
    detail: '',
    failures: 0,
    objective: 'Quarterly review',
    status,
    events: [],
    requests: [],
    steps: [
      outcome === 'confirmed'
        ? { kind: 'manual', label: 'Check with team', status: 'confirmed', detail: '' }
        : {
            kind: 'npm',
            label: 'npm widget@1.0.0',
            detail: '',
            status: status === 'completed' ? 'verified' : 'blocked',
            verifiedAt: status === 'completed' ? date : undefined,
          },
    ],
    auditWarning: outcome === 'reversed' ? 'Withdrawn by provider' : undefined,
    audits: outcome === 'reversed' ? [{ at: date, matched: 0, changed: 1, unknown: 0 }] : undefined,
    feedback: outcome === 'corrected' ? 'already_resolved' : undefined,
  };
}

function shuffle(seed: number) {
  let n = seed;
  return () => {
    n = (Math.imul(1664525, n) + 1013904223) >>> 0;
    return n;
  };
}

describe('Independent continuity replay', function () {
  this.timeout(30000);
  it('matches the fixture ledger across two years with multiple devices and randomized arrival order', async () => {
    // Labels are decided before the service runs. Recency, device order and the
    // number of read attempts cannot turn an ambiguous title into a safe match.
    for (const seed of [17, 103, 211, 886, 1107, 1809, 2027, 3701]) {
      const random = shuffle(seed);
      const totals = { verified: 0, confirmed: 0, failed: 0, reversed: 0, corrected: 0, uncertain: 0 };
      const samples: Assignment[] = [];
      for (let i = 0; i < 730; i++) {
        const now = origin + i * day + (random() % day);
        const outcome = cases[random() % cases.length];
        totals[outcome]++;
        const assignment = record(outcome, time(now), String(i));
        samples.push(assignment);
        const ambiguous = random() % 3 === 1;
        const reference: Candidate = {
          type: 'assignment',
          status: 'waiting',
          title: 'Orion release',
          id: 'primary',
          revision: i + 1,
          updatedAt: time(now),
          summary: 'Review',
          needsDecision: true,
        };
        const other = {
          ...reference,
          id: 'other',
          updatedAt: time(now + 1000),
          title: ambiguous ? reference.title : 'Atlas release',
        };
        const lookup = new WorkMatches(
          'unrelated',
          { query: 'Orion release' },
          undefined,
          new Date(now - day),
        );
        for (const item of random() & 8 ? [reference, other] : [other, reference]) lookup.consider(item);
        const resolution = lookup.answer();
        assert.equal(resolution.resolution, ambiguous ? 'ambiguous' : 'matched');
        if (!ambiguous) assert.equal(resolution.work?.id, 'primary');
        await reconsiderOnSave('owner', assignment, storage, caps);
        const suggested = outcome === 'failed' || outcome === 'reversed';
        const replan = recommend(3);
        replan.observe(assignment);
        assert.equal(replan.results().length, Number(suggested));
        const previous = assignment.planningDecision?.at;
        assignment.updatedAt = time(now + day);
        await reconsiderOnSave('owner', assignment, storage, caps);
        assert.equal(assignment.planningDecision?.at, previous);
        assert.equal(
          assignment.status,
          outcome === 'failed' ? 'failed' : outcome === 'uncertain' ? 'uncertain' : 'completed',
        );
      }
      assert.deepEqual(measure(samples), totals);
    }
  });
});

describe('Release check advice over time', () => {
  function release(pin: string, index: number, outcome: Outcome, repository = 'team/mobile') {
    const date = time(origin + index * day);
    const row = record(outcome, date, String(index));
    row.steps = [
      { kind: 'sync', label: 'sync ' + repository + ' ' + pin + ' main', status: 'verified', verifiedAt: date, detail: '' },
      { kind: 'build', label: 'build ' + repository + ' ' + pin + ' Package', status: 'verified', verifiedAt: date, detail: '' },
    ];
    return row;
  }

  it('replays two years of independent checks, ambiguous outcomes, retries and unrelated lookalikes', () => {
    const pin = (n: number) => n.toString(16).padStart(40, '0');
    const random = shuffle(7129);
    const profiles = ['verified', 'sparse', 'uncertain', 'reversed', 'corrected', 'retry', 'different'] as const;
    let recommendations = 0;
    let abstentions = 0;
    for (let i = 1; i <= 730; i++) {
      const profile = profiles[random() % profiles.length];
      const first = release(pin(i - 1), i - 1, 'verified');
      const later = release(
        pin(profile === 'retry' ? i - 1 : i),
        i,
        profile === 'verified' || profile === 'reversed' || profile === 'corrected' ? profile : 'verified',
        profile === 'different' ? 'team/mobile-preview' : 'team/mobile',
      );
      if (profile === 'uncertain') later.status = 'uncertain';
      const history = profile === 'sparse' ? [first] : [later, first];
      const current = pin(i + 1);
      const target = { steps: ['sync team/mobile ' + current + ' main'] };
      const result = outcomeAdvice(history, target);
      if (profile === 'verified') {
        assert.equal(result?.check, 'build team/mobile ' + current + ' Package');
        assert.equal(outcomeAdvice(history, target, [result.id]), undefined);
        recommendations++;
      } else {
        assert.equal(result, undefined, profile);
        abstentions++;
      }
    }
    assert.ok(recommendations > 50 && abstentions > 500);
  });
});

describe('Evidence and lookup boundaries', () => {
  it('retains the latest audit after stopping alerts and distinguishes an outage from a reversal', () => {
    const row = record('reversed', time(origin), 'test');
    delete row.auditWarning;
    assert.equal(successful(row), false);
    assert.equal(measure([row]).reversed, 1);
    row.audits!.unshift({ at: time(origin + day), matched: 0, unknown: 1, changed: 0 });
    assert.equal(measure([row]).uncertain, 1);
    assert.equal(successful(row), false);
    row.audits!.unshift({ at: time(origin + day * 2), matched: 1, unknown: 0, changed: 0 });
    assert.equal(successful(row), true);
    assert.equal(measure([row]).verified, 1);
  });

  it('prefers an explicit assignment name to a partial same-call chat title', () => {
    const match = new WorkMatches('chat', { query: 'Orchid launch' }, undefined, new Date(origin));
    const row = {
      type: 'assignment',
      id: 'target',
      title: 'Orchid launch',
      summary: '',
      status: 'waiting',
      revision: 1,
      needsDecision: true,
    };
    match.consider({ ...row, id: 'other', type: 'run', title: 'Orchid launch discussion', sameCall: true });
    match.consider(row);
    assert.equal(match.answer().work?.id, 'target');
  });
});
