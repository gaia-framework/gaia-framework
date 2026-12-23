import { describe, expect, it } from 'vitest';
import type { RunEvaluationSample } from '@gaia-framework/browser-sdk';
import { evaluationSample } from './downloadEvaluationSample';

const fixture = {
  version: 1, status: 'completed', partial: false, prompt: 'private',
  tools: [{ tool: 'team_decide', status: 'completed', input: 'private' }],
  team: {
    status: 'partial', tasks: 3, accepted: 2, abandoned: 1, attempts: 4, retries: 1,
    dependencies: 2, messages: 3, delivered: 1, taskDescriptions: ['private'], findings: ['private'],
    reasoning: 'private', notes: ['private'],
    tree: { partial: false, runId: 'private', inputTokens: 82, outputTokens: 14, reportedCostMicroUnits: 0 },
  },
} as const;

describe('Evaluation export', () => {
  it('preserves server team counts and reported zero cost while excluding private evidence', () => {
    const sample = evaluationSample({ ...fixture, tools: [...fixture.tools], children: [], approvals: [] });
    expect(sample.team).toEqual({
      status: 'partial', tasks: 3, accepted: 2, abandoned: 1, attempts: 4, retries: 1,
      dependencies: 2, messages: 3, delivered: 1,
      tree: { partial: false, inputTokens: 82, outputTokens: 14, reportedCostMicroUnits: 0 },
    });
    expect(sample.tools).toEqual([{ tool: 'team_decide', status: 'completed' }]);
    expect(JSON.stringify(sample)).not.toContain('private');
  });

  it('keeps server aliases and strips identifiers from legacy samples without teams', () => {
    const sample = evaluationSample({
      version: 1, status: 'completed', partial: false, approvals: ['rejected'], children: ['completed'],
      durationMs: 2000, inputTokens: 25, outputTokens: 0, reportedCostMicroUnits: 0, compactions: 0,
      tools: [
        { tool: 'custom_7', status: 'completed' }, { tool: 'generate_video', status: 'completed' },
        { tool: 'custom_7', status: 'rejected' }, { tool: 'private', status: 'private' },
      ],
    });
    expect(sample.tools.map(item => item.tool)).toEqual(['custom_7', 'generate_video', 'custom_7', 'unknown']);
    expect(sample.team).toBeUndefined();
    expect(sample.outputTokens).toBe(0);
    expect(JSON.stringify(sample)).not.toContain('private');
  });

  it('leaves missing tree usage absent', () => {
    const input: RunEvaluationSample = {
      ...fixture, tools: [], approvals: [], children: [], team: { ...fixture.team, tree: { partial: true } },
    };
    expect(JSON.parse(JSON.stringify(evaluationSample(input))).team.tree).toEqual({ partial: true });
  });
});
