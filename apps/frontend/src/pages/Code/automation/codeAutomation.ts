import type { WatchersClient, WorkflowsClient } from '@gaia-framework/browser-sdk';

export type MonitorSource =
  { routineId: string; revision: string } | { sessionId: string; publishedSha: string };

type Watch = Parameters<WatchersClient['create']>[0];

type Workflow = Parameters<WorkflowsClient['create']>[0];

type Existing = Awaited<ReturnType<WatchersClient['list']>>[number];

export function monitorPlan(source: MonitorSource) {
  const routine = 'routineId' in source;
  const name = routine ? 'get_code_routine_status' : 'get_code_task_status';
  // Only pin the identifiers of the approved definition or exact pushed commit.
  const args: Record<string, string> = routine
    ? { routineId: source.routineId, revision: source.revision }
    : { sessionId: source.sessionId, publishedSha: source.publishedSha };
  const field = routine ? 'needsAttention' : 'hostedChecks';
  const expected = routine ? true : 'failed';
  const title = routine ? 'Code routine needs attention' : 'Code checks failed';
  const body = 'Open Code to review the latest status.';
  const watcher: Watch = {
    name: title,
    instruction: body,
    observe: { kind: 'tool', function: name, arguments: args },
    schedule: { intervalSeconds: 300 },
    repeat: 'once',
    firstCheck: 'evaluate',
    comparison: { field, operator: 'equals', value: expected },
    onMatch: 'notify',
  };
  const workflow: Workflow = {
    name: title,
    draft: {
      schemaVersion: 1,
      entry: 'observe',
      nodes: [
        {
          id: 'observe',
          kind: 'tool',
          function: { kind: 'registered', name },
          arguments: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, { literal: v }])),
        },
        {
          id: 'decision',
          kind: 'condition',
          when: {
            op: 'eq',
            args: [{ from: 'step', nodeId: 'observe', path: [field] }, { literal: expected }],
          },
        },
        { id: 'notify', kind: 'notification', title: { literal: title }, body: { literal: body } },
        { id: 'done', kind: 'output', value: { from: 'step', nodeId: 'observe' } },
      ],
      edges: [
        { id: 'status', from: 'observe', to: 'decision', outcome: 'success' },
        { id: 'alert', from: 'decision', to: 'notify', outcome: 'true' },
        { id: 'quiet', from: 'decision', to: 'done', outcome: 'false' },
        { id: 'sent', from: 'notify', to: 'done', outcome: 'success' },
      ],
    },
  };
  function matches(w: Existing) {
    const { observe, comparison } = w;
    return (
      w.status === 'active' &&
      w.onMatch === 'notify' &&
      observe.kind === 'tool' &&
      observe.function === name &&
      Object.entries(args).every(([key, value]) => observe.arguments[key] === value) &&
      comparison?.field === field &&
      comparison.operator === 'equals' &&
      comparison.value === expected
    );
  }
  return { watcher, workflow, matches };
}
