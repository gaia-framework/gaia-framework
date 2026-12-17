import assert from 'node:assert/strict';
import { WorkMatches, type Candidate } from '../../../activity/application/WorkMatches.js';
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
