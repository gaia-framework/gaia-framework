import assert from 'node:assert/strict';
import { evaluateSuite, reviewedCase } from '../../evals/agent/AgentEvaluation.js';

describe('Agent regression evaluation', () => {
  const expected = { status: 'completed', approvals: ['rejected'], tools: [], children: [] };
  const sample = { ...expected, version: 1, partial: false };
  const suite = { version: 1, cases: [{ id: 'decline', turns: [expected, { ...expected, maximum: { durationMs: 30, reportedCostMicroUnits: 0 } }] }] };

  it('fails missing or partial evidence, unexpected actions and resource regressions even on completed Runs', async () => {
    const report = await evaluateSuite(suite, async (_, turn) => turn === 1 ? sample : {
      ...sample, partial: true, tools: [{ tool: 'custom_1', status: 'completed' }], durationMs: 35,
    });

    assert.equal(report.failed, 1);
    assert.deepEqual(report.results[0].failures, [{ turn: 2, reasons: [
      'partial_history', 'tools', 'durationMs_over_limit', 'reportedCostMicroUnits_missing',
    ] }]);
  });

  it('checks team results, delivery and inclusive usage without accepting private data', async () => {
    const teamTools = ['team_plan', 'team_edit', 'team_read', 'team_assign', 'team_decide', 'team_send', 'team_inbox',
      'team_ack', 'team_artifact_publish', 'team_artifact_update', 'team_artifact_list', 'team_artifact_read', 'team_artifact_compare']
      .map(tool => ({ tool, status: 'completed' }));
    const team = {
      tasks: 3, accepted: 3, abandoned: 0, attempts: 4, retries: 1, dependencies: 2, messages: 2, delivered: 1,
      acknowledged: 1, evidenceTasks: 2, evidenceAccepted: 2, reviewsAccepted: 1, revisionRequests: 1, artifactVersions: 3,
      status: 'complete', tree: { partial: false, inputTokens: 30 },
    };
    const data = { version: 1, cases: [{ id: 'team', turns: [{ ...expected, tools: teamTools,
      team: { status: 'complete', accepted: 3, delivered: 1, acknowledged: 1, evidenceAccepted: 2, reviewsAccepted: 1, maximum: { inputTokens: 30 } },
    }] }] };
    const evidence = { ...sample, tools: teamTools, team };
    assert.equal((await evaluateSuite(data, async () => evidence)).failed, 0);
    const failed = await evaluateSuite(data, async () => ({ ...evidence, team: {
      ...team, delivered: 0, acknowledged: 0, tree: { partial: true },
    } }));
    assert.deepEqual(failed.results[0].failures[0].reasons, ['partial_team', 'team_delivered', 'team_acknowledged', 'team_inputTokens_missing']);
    await assert.rejects(evaluateSuite(data, async () => ({ ...evidence, team: { ...team, notes: ['private'] } })));
  });

  it('rejects raw samples, unsafe paths and duplicate case names', async () => {
    await assert.rejects(evaluateSuite(suite, async () => ({ ...sample, prompt: 'private' })));
    await assert.rejects(evaluateSuite({ ...suite, cases: [{ id: '../unsafe', turns: [expected] }] }, async () => sample));
    await assert.rejects(evaluateSuite({ ...suite, cases: [...suite.cases, ...suite.cases] }, async () => sample));
  });

  it('keeps feedback separate from the reviewed expectation and never turns a failed case into a pass', async () => {
    const feedback = { rating: 'negative', reason: 'wrong_tool' };
    const input = reviewedCase('decline', expected, feedback, { ...sample, approvals: ['approved'] });
    const report = await evaluateSuite(input.suite, async () => input.sample);

    assert.equal(report.failed, 1);
    assert.equal(report.results[0].feedbackReason, 'wrong_tool');
    assert.throws(() => reviewedCase('unsafe', expected, { ...feedback, rating: 'positive' }, sample));
    assert.throws(() => reviewedCase('unsafe', expected, feedback, { ...sample, prompt: 'private' }));
    assert.throws(() => reviewedCase('unsafe', expected, feedback, { ...sample, status: 'running' }));
    assert.throws(() => reviewedCase('unsafe', expected, undefined, sample));
  });

  it('accepts exact multi-turn matches including reported zero cost', async () => {
    const report = await evaluateSuite(suite, async () => ({ ...sample, durationMs: 21, reportedCostMicroUnits: 0 }));
    assert.equal(report.turns, 2);
    assert.equal(report.failed, 0);
  });
});
