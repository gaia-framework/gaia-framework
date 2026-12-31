import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import type {
  Workflow, WorkflowExecution, WorkflowStep, WorkflowVersion,
} from '../../../src/modules/workflows/domain/Workflow.js';
import type {
  WorkflowCapabilitiesResponse, WorkflowEventsResponse, WorkflowSignalsResponse, WorkflowValidationResponse,
} from './WorkflowTestHttp.ts';
import { loginWorkflowTestOwner } from './WorkflowTestHttp.ts';

await using session = await loginWorkflowTestOwner();
const { request } = session;

async function waitFor(id: string, status: string) {
  const timeout = Date.now() + 120_000;
  while (Date.now() < timeout) {
    const { execution } = await request<{ execution: WorkflowExecution }>('workflow-executions/' + id);
    if (execution.status === status) return execution;
    if (['failed', 'needs_attention', 'cancelled'].includes(execution.status))
      throw new Error('Unexpected execution state ' + execution.status + ' ' + execution.reason);
    await delay(400);
  }
  throw new Error('Timed out waiting for ' + status);
}

async function reachWorkerMilestone(sent: string, expected: string) {
  assert.ok(process.send, 'Worker replacement requires the matrix child process');

  const response = new Promise<unknown>((resolve) => process.once('message', resolve));
  process.send(sent);
  assert.equal(await response, expected);
}

const { workflow } = await request<{ workflow: Workflow }>('workflows', 'POST', {
  name: 'Release review ' + randomUUID().slice(0, 8),
  draft: {
    schemaVersion: 1,
    entry: 'review',
    nodes: [
      { id: 'review', kind: 'decision', prompt: 'Approve this test release?' },
      { id: 'approved', kind: 'output', value: { from: 'input', path: ['release'] } },
      { id: 'declined', kind: 'output', value: { literal: 'declined' } },
    ],
    edges: [
      { id: 'yes', from: 'review', outcome: 'approve', to: 'approved' },
      { id: 'no', from: 'review', outcome: 'reject', to: 'declined' },
    ],
    layout: { review: { x: 50, y: 120 }, approved: { x: 400, y: 40 }, declined: { x: 400, y: 210 } },
  },
});
const key = () => ({ 'Idempotency-Key': randomUUID() });
const root = 'workflows/' + workflow.id;
const validation = await request<WorkflowValidationResponse>(root + '/validations', 'POST', { draft: workflow.draft });
assert.equal(validation.valid, true);
const { version } = await request<{ version: WorkflowVersion }>(root + '/versions', 'POST', { revision: workflow.revision }, key());
const { runtimeProfiles } = await request<WorkflowCapabilitiesResponse>('workflow-capabilities');
const names = (process.env.GAIA_WORKFLOW_TEST_PROFILES ?? 'native,temporal-self-hosted,temporal-cloud').split(',');
for (const profile of names) {
  assert.ok(
    runtimeProfiles.some((r: { id: string }) => r.id === profile),
    'Missing profile ' + profile,
  );

  const input = { input: { release: 'release-42' }, version: version.version, runtimeProfile: profile };
  const admission = key();
  const { execution } = await request<{ execution: WorkflowExecution }>(root + '/executions', 'POST', input, admission);
  const replay = await request<{ execution: WorkflowExecution }>(root + '/executions', 'POST', input, admission);
  assert.equal(replay.execution.id, execution.id);

  const id = execution.id;
  await waitFor(id, 'waiting');
  const replacingWorker = process.env.GAIA_WORKFLOW_TEST_REPLACE_WORKER === 'offline-command';
  if (replacingWorker) await reachWorkerMilestone('workflow-decision-durable', 'workflow-worker-offline');
  const { steps } = await request<{ steps: WorkflowStep[] }>('workflow-executions/' + id + '/steps');
  const decision = key();
  const command = { stepId: steps[0].id, decision: 'approve' };
  const accepted = await request<WorkflowSignalsResponse>('workflow-executions/' + id + '/signals', 'POST', command, decision);
  assert.equal(accepted.execution.id, id);
  assert.ok(accepted.command.id);

  const replayedCommand = await request<WorkflowSignalsResponse>('workflow-executions/' + id + '/signals', 'POST', command, decision);
  assert.equal(replayedCommand.command.id, accepted.command.id);
  if (replacingWorker) {
    await delay(1500);
    const parked = await request<{ execution: WorkflowExecution }>('workflow-executions/' + id);
    assert.equal(parked.execution.status, 'waiting', 'The API must admit commands while the worker is offline');
    await reachWorkerMilestone('workflow-decision-queued', 'workflow-worker-replaced');
  }
  assert.equal((await waitFor(id, 'completed')).output, 'release-42');

  const history = await request<WorkflowEventsResponse>('workflow-executions/' + id + '/events?limit=2');
  assert.equal(history.events.length, 2);

  const next = await request<WorkflowEventsResponse>('workflow-executions/' + id + '/events?after=' + history.nextCursor);
  assert.ok(next.events.length > 0);
  assert.ok(next.events.every((e: { sequence: number }) => e.sequence > history.nextCursor));
  console.log(
    JSON.stringify({
      profile,
      workflowId: workflow.id,
      executionId: id,
      result: 'release-42',
      sequence: next.highWater,
    }),
  );
}

/** Exercise pinned nested execution and branch joins on the public API. */
async function publishFixture(name: string, draft: unknown) {
  const { workflow } = await request<{ workflow: Workflow }>('workflows', 'POST', { name, draft });
  const route = 'workflows/' + workflow.id;
  const validation = await request<WorkflowValidationResponse>(route + '/validations', 'POST', { draft });
  assert.ok(validation.valid, JSON.stringify(validation.diagnostics));

  const { version } = await request<{ version: WorkflowVersion }>(route + '/versions', 'POST', { revision: workflow.revision }, key());
  return { workflowId: workflow.id, version: version.version };
}

async function largerGraph(profiles: string[]) {
  const label = 'Workflow qualification ' + randomUUID().slice(0, 8);
  const leaf = await publishFixture(label + ' · child', {
    schemaVersion: 1,
    entry: 'value',
    nodes: [{ id: 'value', kind: 'output', value: { from: 'input' } }],
    edges: [],
  });
  const branches = Array.from({ length: 6 }, (_, i) => ({
    ...leaf,
    id: 'branch-' + i,
    input: { literal: i + 1 },
  }));
  const shared = await publishFixture(label + ' · parallel stage', {
    schemaVersion: 1,
    entry: 'split',
    nodes: [
      { id: 'split', kind: 'parallel', branches, join: 'all', maxConcurrency: 3 },
      { id: 'result', kind: 'output', value: { from: 'step', nodeId: 'split' } },
    ],
    edges: [{ id: 'collect', from: 'split', outcome: 'success', to: 'result' }],
  });
  const chain = Array.from({ length: 32 }, (_, i) => ({
    id: 'stage-' + i,
    label: 'Review stage ' + (i + 1),
    kind: 'transform',
    value: { from: 'step', nodeId: i ? 'stage-' + (i - 1) : 'parallel' },
  }));
  const parent = await publishFixture(label + ' · release pipeline', {
    schemaVersion: 1,
    entry: 'parallel',
    nodes: [
      { id: 'parallel', kind: 'subworkflow', ...shared, input: { from: 'input' } },
      ...chain,
      { id: 'items', kind: 'forEach', ...leaf, items: { from: 'step', nodeId: 'stage-31' }, maxConcurrency: 2 },
      {
        id: 'check',
        kind: 'condition',
        when: { op: 'eq', args: [{ from: 'input', path: ['approve'] }, { literal: true }] },
      },
      { id: 'ready', kind: 'output', value: { from: 'step', nodeId: 'items' } },
      { id: 'hold', kind: 'output', value: { literal: 'held' } },
    ],
    edges: [
      ...['parallel', ...chain.map((n) => n.id), 'items'].map((from, index, steps) => ({
        id: 'link-' + index,
        from,
        to: steps[index + 1] ?? 'check',
        outcome: 'success',
      })),
      { id: 'pass', from: 'check', to: 'ready', outcome: 'true' },
      { id: 'fail', from: 'check', to: 'hold', outcome: 'false' },
    ],
    groups: [{ id: 'review', label: 'Review stages', nodeIds: chain.map((n) => n.id), collapsed: true }],
  });
  await Promise.all(
    profiles.map(async (runtimeProfile) => {
      const { execution } = await request<{ execution: WorkflowExecution }>(
        'workflows/' + parent.workflowId + '/executions',
        'POST',
        {
          version: parent.version,
          input: { approve: true },
          runtimeProfile,
        },
        key(),
      );
      const end = Date.now() + 12 * 60_000;
      for (;;) {
        const { execution: current } = await request<{ execution: WorkflowExecution }>('workflow-executions/' + execution.id);
        if (current.status === 'completed') {
          assert.deepEqual(current.output, [1, 2, 3, 4, 5, 6]);
          console.log(
            JSON.stringify({
              runtimeProfile,
              largeExecution: execution.id,
              workflow: parent.workflowId,
              output: current.output,
            }),
          );
          return;
        }
        assert.ok(
          Date.now() < end && !['failed', 'needs_attention', 'cancelled'].includes(current.status),
          JSON.stringify({ id: execution.id, status: current.status, reason: current.reason }),
        );
        await delay(1000);
      }
    }),
  );
}

if (process.env.GAIA_WORKFLOW_LARGE_ACCEPTANCE === '1') await largerGraph(names);

async function notificationDelivery(profiles: string[]) {
  const { categories } = await request<{ categories: { workflows: { toast: boolean; push: boolean } } }>('notifications/preferences');
  assert.equal(typeof categories.workflows.toast, 'boolean');
  assert.equal(categories.workflows.push, false, 'Use a disposable owner with workflow push disabled');

  const published = await publishFixture('Notification delivery ' + randomUUID().slice(0, 8), {
    schemaVersion: 1,
    entry: 'notify',
    nodes: [
      {
        id: 'notify',
        kind: 'notification',
        title: { literal: 'Review complete' },
        body: { literal: 'Open the execution.' },
      },
      { id: 'out', kind: 'output', value: { from: 'step', nodeId: 'notify', path: ['notificationId'] } },
    ],
    edges: [{ id: 'next', from: 'notify', to: 'out', outcome: 'success' }],
  });

  for (const runtimeProfile of profiles) {
    const { execution } = await request<{ execution: WorkflowExecution }>(
      'workflows/' + published.workflowId + '/executions',
      'POST',
      { version: published.version, runtimeProfile, input: {} },
      key(),
    );
    const completed = await waitFor(execution.id, 'completed');
    assert(typeof completed.output === 'string');
    const notice = await request<{
      id: string;
      type: string;
      sourceId: string;
      action: { type: string; targetId: string; href: string };
    }>(
      'notifications/' + encodeURIComponent(completed.output),
    );
    assert.equal(notice.type, 'workflow.notification');
    assert.equal(notice.sourceId, execution.id);
    assert.equal(notice.action.type, 'open_workflow_run');
    assert.equal(notice.action.targetId, execution.id);
    assert.equal(notice.action.href, '/workflow-executions/' + execution.id);
    console.log(JSON.stringify({ runtimeProfile, executionId: execution.id, notificationId: notice.id }));
  }
}

if (process.env.GAIA_WORKFLOW_NOTIFICATION_ACCEPTANCE === '1') await notificationDelivery(names);
