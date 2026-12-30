import { describe, it, expect } from 'vitest';
import { monitorPlan } from './codeAutomation';

describe('Code observation templates', () => {
  it('pins the approved routine revision and limits delivery to one notification', () => {
    const source = { routineId: 'verify', revision: 'c'.repeat(64) };
    const plan = monitorPlan(source);
    expect(plan.watcher).toMatchObject({
      repeat: 'once',
      onMatch: 'notify',
      schedule: { intervalSeconds: 300 },
      observe: { kind: 'tool', function: 'get_code_routine_status', arguments: source },
      comparison: { field: 'needsAttention', value: true },
    });
    const current = { ...plan.watcher, status: 'active' } as Parameters<typeof plan.matches>[0];
    expect(plan.matches(current)).toBe(true);
    expect(plan.matches({ ...current, status: 'completed' })).toBe(false);
    expect(plan.matches({ ...current, onMatch: 'run' })).toBe(false);
    expect(monitorPlan({ ...source, revision: 'b'.repeat(64) }).matches(current)).toBe(false);
    expect(plan.workflow.draft?.nodes.map((n) => n.kind)).toEqual([
      'tool',
      'condition',
      'notification',
      'output',
    ]);
    expect(plan.workflow.draft?.edges).toContainEqual(
      expect.objectContaining({ from: 'decision', to: 'done', outcome: 'false' }),
    );
  });
  it('uses the pushed SHA for both templates and excludes incidental source data', () => {
    const source = { sessionId: 'my-session', publishedSha: 'a'.repeat(40), prompt: 'private user data' };
    const { watcher, workflow } = monitorPlan(source);
    expect(watcher.comparison).toMatchObject({ field: 'hostedChecks', value: 'failed' });
    expect(workflow.draft?.nodes[0]).toMatchObject({
      function: { name: 'get_code_task_status' },
      arguments: { publishedSha: { literal: source.publishedSha } },
    });
    expect(JSON.stringify({ watcher, workflow })).not.toContain(source.prompt);
  });
});
