import assert from 'node:assert/strict';
import type { Assignment, Step } from '../domain/Assignment.js';
import { actions } from '../domain/Assignment.js';
import type { Evidence } from './Ports.js';
import { evaluate, prerequisites } from './Reconcile.js';

const at = '2026-12-15T13:00:00.000Z';
const now = Date.parse(at);
const pinned = 'Same reviewed repository, head, base and actor';
const draft = (): Step => ({
  label: 'draft-pr owner/repo patch main',
  kind: 'draft-pr',
  status: 'running',
  authorizedAt: at,
  executionId: '55',
  detail: pinned,
});

function plan(...steps: Step[]): Assignment {
  return {
    id: 'plan',
    permission: 'review',
    objective: 'Prepare a release',
    revision: 4,
    status: 'running',
    expiresAt: '2026-12-18T13:00:00.000Z',
    createdAt: at,
    updatedAt: at,
    steps,
    detail: '',
    failures: 0,
    requests: [],
    events: [],
  };
}

function evidence(overrides: Partial<Evidence> = {}): Evidence {
  return {
    valid: async () => true,
    goal: async () => [],
    observe: async () => new Map(),
    workflow: async () => ({ name: 'Release', version: 1 }),
    dispatch: async () => assert.fail('Never dispatch on readback'),
    cancel: async () => assert.fail('Never cancel on readback'),
    inspect: async () => 'completed',
    ...overrides,
  };
}

describe('Delegation revalidation', () => {
  it('checks the original draft before closing, including after a wait and an outage', async () => {
    let checks = 0;
    const assignment = plan(draft(), {
      kind: 'wait',
      label: 'wait 2026-12-15T14:00:00.000Z',
      status: 'pending',
      detail: 'Wait an hour.',
    });
    const gate = evidence({
      inspect: async (_owner, id, step) => {
        assert.equal(id, '55');
        assert.equal(step.detail, pinned);
        if (++checks === 2) throw new Error('Provider unavailable');
        return checks === 3 ? 'unknown' : 'completed';
      },
    });
    await evaluate('owner', assignment, gate, now);
    assert.equal(checks, 1);
    assert.equal(assignment.status, 'monitoring');
    const next = now + 3_600_000;
    for (let n = 0; n < 2; n++) {
      await evaluate('owner', assignment, gate, next + n * 60_000);
      assert.equal(assignment.status, 'uncertain');
      assert.equal(assignment.steps[0].status, 'blocked');
      assert.equal(assignment.steps[0].verifiedAt, undefined);
      assert.deepEqual(actions(assignment), [
        'check',
        'stop',
        'wrong_result',
        'already_resolved',
        'bad_timing',
        'wrong_context',
      ]);
      assert.equal(assignment.result, undefined);
    }
    await evaluate('owner', assignment, gate, next + 120_000);
    assert.equal(assignment.status, 'completed');
    assert.equal(checks, 4);
    assert.ok(assignment.result?.includes(pinned));
  });

  it('requires a new successful readback before any subsequent effect', async () => {
    for (const kind of ['draft-pr', 'workflow', 'remind'] as const) {
      const assignment = plan(
        { ...draft(), kind, status: 'verified', verifiedAt: at },
        {
          label: 'workflow second',
          kind: 'workflow',
          status: 'pending',
          detail: 'Version 1',
        },
      );
      const proof = evidence({ inspect: async () => 'cancelled' });
      assert.equal(await prerequisites('owner', assignment, proof, now), false);
      assert.equal(assignment.status, 'uncertain');
      assert.equal(assignment.steps[1].status, 'pending');
    }
  });

  it('does not read any previously dispatched effect after source revocation', async () => {
    const assignment = plan(draft());
    let providerCalls = 0;
    const proof = evidence({
      visible: async () => false,
      inspect: async () => {
        providerCalls++;
        return 'completed';
      },
    });
    await evaluate('owner', assignment, proof, now);
    assert.equal(assignment.status, 'uncertain');
    assert.equal(providerCalls, 0);
  });

  it('pauses when linked goal evidence is stale, missing or changes during an observation', async () => {
    for (const initial of ['updated', undefined, 'original']) {
      const assignment = plan({ kind: 'npm', label: 'npm sample@1.0.0', status: 'pending', detail: '' });
      assignment.goalId = 'goal';
      assignment.goalDigest = 'original';
      let current = initial;
      let reads = 0;
      const proof = evidence({
        goalDigest: async () => current,
        observe: async () => {
          reads++;
          current = 'edited';
          return new Map([['npm sample@1.0.0', { done: true, detail: 'Published' }]]);
        },
      });
      await evaluate('owner', assignment, proof, now);
      assert.equal(assignment.status, 'paused');
      assert.equal(reads, initial === 'original' ? 1 : 0);
      assert.equal(assignment.result, undefined);
    }
  });

  it('does not grandfather unpinned legacy goals', async () => {
    const assignment = plan({ label: 'Finish', kind: 'manual', status: 'confirmed', detail: 'Confirmed' });
    assignment.goalId = 'goal';
    await evaluate('owner', assignment, evidence(), now);
    assert.equal(assignment.status, 'paused');
  });
});
