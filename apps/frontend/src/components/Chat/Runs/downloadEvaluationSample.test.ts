import { describe, expect, it } from 'vitest';
import type { RunInspection } from '@gaia-framework/browser-sdk';
import { evaluationSample } from './downloadEvaluationSample';

const at = '2026-01-01T00:00:00.000Z';
const run: RunInspection = {
  status: 'completed',
  runId: 'private-run',
  model: 'private-model',
  createdAt: at,
  admissionTraceId: 'private-trace',
  completedAt: '2026-01-01T00:00:02.000Z',
  gaps: [],
  context: { compactions: 0 },
  usage: { reservations: 2, unpriced: 0, missingTokenReports: 0, inputTokens: 25, outputTokens: 0, reportedCostMicroUnits: 0 },
  timeline: [
    { at, kind: 'tool', name: 'private-service', status: 'completed' },
    { at, kind: 'tool', name: 'generate_video', status: 'completed' },
    { at, kind: 'tool', name: 'private-service', status: 'rejected' },
    { at, kind: 'approval', status: 'rejected' },
    { at, kind: 'subagent', runId: 'private-child', status: 'completed' },
  ],
};

describe('Evaluation export', () => {
  it('keeps stable aliases within a turn and strips operational identifiers, dates and model names', () => {
    const sample = evaluationSample(run);

    expect(sample).toEqual({
      version: 1, status: 'completed', durationMs: 2000, partial: false,
      inputTokens: 25, outputTokens: 0, reportedCostMicroUnits: 0, compactions: 0,
      approvals: ['rejected'], children: ['completed'],
      tools: [
        { tool: 'custom_1', status: 'completed' },
        { tool: 'generate_video', status: 'completed' },
        { tool: 'custom_1', status: 'rejected' },
      ],
    });
    expect(JSON.stringify(sample)).not.toContain('private');
  });

  it('does not turn gaps, estimates or partial token usage into authoritative totals', () => {
    const sample = evaluationSample({
      ...run, gaps: ['records_limited'],
      usage: { ...run.usage, missingTokenReports: 1, estimatedCostMicroUnits: 0 },
    });

    expect(sample.partial).toBe(true);
    expect(sample.inputTokens).toBeUndefined();
    expect(sample.outputTokens).toBeUndefined();
    expect(sample.reportedCostMicroUnits).toBeUndefined();
  });
});
