import assert from 'node:assert/strict';
import type { RunInspection } from '../../dtos/runs/RunInspectionDto.js';
import type { AgentTeam } from '../../../domain/models/subagents/AgentTeam.js';
import { evaluationSample } from './evaluationSample.js';
import { summarize } from './inspectionUsage.js';

describe('Agent Team evaluation export', () => {
  const started = new Date().toISOString();
  const root = { inputTokens: 10, outputTokens: 5, reportedCostMicroUnits: 9 };
  const child = { inputTokens: 8, outputTokens: 4, reportedCostMicroUnits: 3 };
  const usage = summarize([root]);
  const run: RunInspection = {
    runId: 'private-root', status: 'completed', createdAt: started, usage,
    tree: { nodes: [
      { runId: 'private-root', status: 'completed', createdAt: started, usage },
      { runId: 'private-child', status: 'completed', createdAt: started, usage: summarize([child]) },
    ], usage: summarize([root, child]), partial: false },
    context: {}, timeline: [], gaps: [],
  };
  const board: AgentTeam = {
    rootRunId: run.runId, objective: 'private-goal', revision: 4, sequence: 4, status: 'complete', roles: [], notes: [],
    limits: { maxTasks: 3, maxNotes: 4, messaging: false, maxAttempts: 2, maxDependencies: 3 },
    tasks: [{
      key: 'private-task', instructions: 'private', role: 'r', state: 'accepted', acceptance: 'private', dependsOn: [],
      revision: 1, attempts: [{ attempt: 1, childRunId: 'private-child', subagentId: 'private-worker',
        status: 'completed', inputs: [], instructions: 'private', revision: 1, prerequisites: [] }],
    }],
  };

  it('preserves lead-only numbers, exports each child once and omits identifiers and text', () => {
    const sample = evaluationSample(run, board);
    assert.equal(sample.inputTokens, 10);
    assert.equal(sample.team?.accepted, 1);
    assert.deepEqual(sample.team?.tree, { partial: false, inputTokens: 18, outputTokens: 9, reportedCostMicroUnits: 12 });
    assert.ok(!JSON.stringify(sample).includes('private'));
    assert.ok(!('team' in evaluationSample(run)));
  });

  it('counts only accepted evidence and reviews and omits workspace content', () => {
    const task = { ...board.tasks[0], requiredArtifacts: ['private-output'] };
    const sample = evaluationSample(run, {
      ...board,
      tasks: [task, { ...task, key: 'private-review', independentReview: true, dependsOn: [task.key] },
        { ...task, key: 'private-open', state: 'abandoned', attempts: [] }],
      notes: [{
        id: 'private-id', from: 'private-task', to: 'private-review', text: 'private message',
        senderRunId: 'private-child', recipientRunId: 'private-reviewer', createdAt: started,
        deliveredAt: started, acknowledgedAt: started,
      }],
      artifacts: [{
        key: 'private-output', title: 'private', text: 'private report', mediaIds: ['private-image'],
        taskKey: task.key, childRunId: 'private-child', version: 1, createdAt: started,
      }],
    });
    assert.equal(sample.team?.acknowledged, 1);
    assert.equal(sample.team?.artifactVersions, 1);
    assert.equal(sample.team?.evidenceTasks, 3);
    assert.equal(sample.team?.evidenceAccepted, 2);
    assert.equal(sample.team?.reviewsAccepted, 1);
    assert.ok(!JSON.stringify(sample).includes('private'));
  });

  it('withholds incomplete aggregates and never passes estimates off as reported cost', () => {
    const tree = run.tree!;
    const missing = evaluationSample({ ...run, tree: { ...tree, nodes: tree.nodes.slice(0, 1) } }, board);
    assert.equal(missing.team?.tree.partial, true);
    assert.equal(missing.team?.tree.inputTokens, undefined);
    const unknown = evaluationSample({ ...run, tree: { ...tree, usage: summarize([root, { estimatedCostMicroUnits: 3 }]) } }, board);
    assert.equal(unknown.team?.tree.outputTokens, undefined);
    assert.equal(unknown.team?.tree.reportedCostMicroUnits, undefined);
  });
});
