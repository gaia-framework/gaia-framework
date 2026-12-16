import assert from 'node:assert/strict';
import type { Knex } from 'knex';
import type { InsightService } from '../../proactive-intelligence/application/InsightService.js';
import type { Goal } from '../../proactive-intelligence/domain/continuity/Continuity.js';
import type { WorkflowService } from '../../workflows/application/WorkflowService.js';
import type { Assignment, Step } from '../domain/Assignment.js';
import type { Reminder } from './Reminder.js';
import type { RepositoryAction } from './RepositoryAction.js';
import { GaiaEvidence } from './GaiaEvidence.js';

describe('Owner-scoped goal revision proof', () => {
  it('binds workflow evidence to the original admission and avoids dispatch after a goal edit', async () => {
    const owner = 'user';
    const step: Step = {
      kind: 'workflow',
      status: 'verified',
      label: 'workflow w',
      version: 2,
      executionId: 'first',
      detail: 'Pinned workflow',
    };
    const at = '2026-12-15T13:00:00.000Z';
    const assignment: Assignment = {
      id: 'plan',
      goalId: 'goal',
      permission: 'review',
      objective: 'Check',
      revision: 1,
      status: 'running',
      expiresAt: '2026-12-20T14:00:00.000Z',
      createdAt: at,
      updatedAt: at,
      steps: [step],
      failures: 0,
      requests: [],
      events: [],
      detail: '',
    };
    const calls: string[] = [];
    const workflow = {
      receipt: async (user: string, id: string, version: number, key: string) => {
        assert.deepEqual([user, id, version, key], [owner, 'w', 2, 'delegation-plan-0']);
        return { id: 'first' };
      },
      execution: async (_user: string, id: string) => {
        calls.push(id);
        return { status: 'completed' };
      },
      start: async () => assert.fail('stale goal reached dispatch'),
    };
    const goals = { delegationGoals: async () => [] };
    const proof = new GaiaEvidence(
      goals as unknown as InsightService,
      workflow as unknown as WorkflowService,
      {} as Knex,
      {} as Reminder,
      {} as RepositoryAction,
    );
    assert.equal(await proof.inspect(owner, 'first', step, assignment), 'completed');
    assert.equal(await proof.inspect(owner, 'second', step, assignment), 'unknown');
    assert.deepEqual(calls, ['first']);
    assignment.goalDigest = 'obsolete';
    await assert.rejects(proof.dispatch(owner, assignment, step), /linked goal changed/);
  });

  it('pins the authored target, version, scope and ordered milestones without binding background observations', async () => {
    const input: Goal = {
      id: 'goal',
      projectId: 'project',
      assistantId: null,
      state: 'active',
      title: 'Release',
      changedAt: 2,
      targetAt: '2026-12-21T20:00:00.000Z',
      steps: [
        { label: 'Build', done: false, minutes: 5 },
        { label: 'Ship', done: false },
      ],
    };
    let current = input;
    const reader = { delegationGoals: async (owner: string) => (owner === 'user' ? [current] : []) };
    const proof = new GaiaEvidence(
      reader as InsightService,
      {} as WorkflowService,
      {} as Knex,
      {} as Reminder,
      {} as RepositoryAction,
    );
    const target = { projectId: 'project', goalId: 'goal' };
    const digest = await proof.goalDigest('user', target);
    assert.match(digest!, /^[0-9a-f]{64}$/);
    assert.equal(await proof.goalDigest('other', target), undefined);
    assert.equal(await proof.goalDigest('user', { ...target, assistantId: 'different' }), undefined);
    assert.equal(await proof.goalDigest('user', { goalId: 'goal' }), undefined);
    current = { ...input, observations: [], changes: [], links: [] };
    assert.equal(await proof.goalDigest('user', target), digest);
    const changes: Partial<Goal>[] = [
      { title: 'Different' },
      { changedAt: 3 },
      { targetAt: undefined },
      { state: 'paused' },
      { steps: [] },
      { steps: [...input.steps].reverse() },
      { steps: [{ ...input.steps[0], done: true }, input.steps[1]] },
      { steps: [{ ...input.steps[0], minutes: 60 }, input.steps[1]] },
    ];
    for (const patch of changes) {
      current = { ...input, ...patch };
      assert.notEqual(await proof.goalDigest('user', target), digest);
    }
  });
});
