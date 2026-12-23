import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import { planTeam, recordAttempt, decide } from '../../../domain/services/subagents/AgentTeamPlan.js';
import { recordTeamTiming } from './AgentTeamTiming.js';

describe('Agent Team measurements', () => {
  it('uses measured intervals and excludes task content and identifiers from labels', () => {
    const recordHistogram = sinon.stub();
    const metrics = { recordHistogram } as unknown as MetricsService;
    const spec = { role: 'reader', instructions: 'private', acceptance: 'secret', dependsOn: [] };
    const board = planTeam('parent', {
      kind: 'plan', objective: 'private', roles: [{ key: 'reader', name: 'Reviewer' }],
      limits: { maxTasks: 2, maxDependencies: 2, maxAttempts: 2, messaging: false, maxNotes: 2 },
      tasks: [{ ...spec, key: 'A' }],
    });
    const task = board.tasks[0];
    const assignment = { expectedTaskRevision: task.revision, expectedBindingRevision: 1, inputs: [] };
    recordAttempt(board, 'A', assignment, 'worker', 'child');
    task.readyAt = 1000;
    task.attempts[0].admittedAt = 2100;
    recordTeamTiming(metrics, board, { kind: 'assign', key: 'A', assignment });
    assert.deepEqual(recordHistogram.firstCall.args, ['gaia.agent_teams.phase.duration', 1.1, { phase: 'ready_to_admission' }]);

    task.state = 'review';
    task.attempts[0].status = 'completed';
    const decision = {
      expectedTaskRevision: task.revision, childRunId: 'child', attempt: 1, decision: 'accept' as const, reason: 'verified',
    };
    decide(board, 'A', decision);
    recordTeamTiming(metrics, board, { kind: 'decide', key: 'A', decision });
    sinon.assert.calledOnce(recordHistogram);

    task.attempts[0].completedAt = 4000;
    task.attempts[0].decidedAt = 5300;
    recordTeamTiming(metrics, board, { kind: 'decide', key: 'A', decision });
    assert.deepEqual(recordHistogram.lastCall.args, ['gaia.agent_teams.phase.duration', 1.3, { phase: 'completion_to_decision' }]);
  });
});
