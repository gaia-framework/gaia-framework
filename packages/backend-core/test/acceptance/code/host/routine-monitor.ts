// Cross-client contract proof. Use the actual Assistant templates against an
// isolated GAIA installation with a deliberately failing, read-only check.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { monitorPlan } from '../../../../../../apps/frontend/src/pages/Code/automation/codeAutomation.ts';
import type { Task } from '../../../../build/src/modules/code/domain/Session.js';

export type MonitorCall = <T>(
  path: string,
  body?: unknown,
  token?: string,
  method?: string,
  extra?: Record<string, string>,
) => Promise<T>;

export interface RoutineList {
  routines: {
    id: string;
    revision: string;
    kind: string;
    schedule?: { id: string };
    recentRuns: { id: string; savedChecks: string }[];
  }[];
}

type Watcher = Parameters<ReturnType<typeof monitorPlan>['matches']>[0];
type WorkflowRun = { id: string; status: string; output: { needsAttention: boolean; savedChecks: string } };
type WatchCheck = { status: string; decision: string; deliveryStatus: string };

async function eventually<T>(read: () => Promise<T | undefined | null>): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (value) return value;
    await pause(1000);
  }
  throw new Error('Automation did not settle');
}

export async function verifyFailure(call: MonitorCall, wait: (id: string) => Promise<Task>) {
  const caps = await call<{ statusAlerts: boolean; statusWorkflows: boolean }>('/code/capabilities');
  assert.equal(caps.statusAlerts, true);
  assert.equal(caps.statusWorkflows, true);
  const active = await call<RoutineList>('/code/routines');
  const routine = active.routines.find((r) => r.id === 'monitor-failure');
  assert.ok(routine, 'Expected monitor-failure routine');
  const { id, revision } = routine;
  const row = await call<Task>('/code/routines', { id, revision, requestId: randomUUID() });
  const finished = await wait(row.id);
  assert.equal(finished.review?.checks[0]?.status, 'failed');
  const recent = (await call<RoutineList>('/code/routines')).routines.find((r) => r.id === id)?.recentRuns[0];
  assert.ok(recent);
  assert.equal(recent.id, row.id);
  assert.equal(recent.savedChecks, 'failed');
  const plan = monitorPlan({ routineId: id, revision });
  const post = <T>(path: string, body: unknown) =>
    call<T>(path, body, undefined, 'POST', { 'Idempotency-Key': randomUUID() });
  const { watcher } = await post<{ watcher: Watcher }>('/watchers', plan.watcher);
  try {
    assert(plan.matches(watcher));
    const { workflow } = await post<{ workflow: { id: string; revision: string } }>(
      '/workflows',
      plan.workflow,
    );
    const path = '/workflows/' + workflow.id;
    const { version } = await post<{ version: { version: number } }>(path + '/versions', {
      revision: workflow.revision,
    });
    const { execution } = await post<{ execution: { id: string } }>(path + '/executions', {
      version: version.version,
      input: {},
    });
    const run = '/workflow-executions/' + execution.id;
    const result = await eventually(async () => {
      const { execution } = await call<{ execution: WorkflowRun }>(run);
      return ['completed', 'failed', 'cancelled'].includes(execution.status) ? execution : null;
    });
    assert.equal(result.status, 'completed');
    assert.equal(result.output.needsAttention, true);
    assert.equal(result.output.savedChecks, 'failed');
    const { steps } = await call<{ steps: { nodeId: string; status: string }[] }>(run + '/steps');
    assert(steps.some((s) => s.nodeId === 'notify' && s.status === 'completed'));
    const check = await eventually(async () =>
      (await call<{ checks: WatchCheck[] }>('/watchers/' + watcher.id + '/checks')).checks.find(
        (c) => c.status === 'completed',
      ),
    );
    assert.equal(check.decision, 'notify');
    assert.equal(check.deliveryStatus, 'delivered');
    console.log('Watcher result', check.decision, check.deliveryStatus);
    assert.equal((await call<{ watcher: Watcher }>('/watchers/' + watcher.id)).watcher.status, 'completed');
    assert.equal((await call<Task>('/code/sessions/' + row.id)).version, finished.version);
    console.log(
      'Failed check delivered a one-shot watcher alert and a workflow notification without editing the task',
    );
  } finally {
    await call('/watchers/' + watcher.id, undefined, undefined, 'DELETE');
  }
}
