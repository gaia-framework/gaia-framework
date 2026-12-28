// Cross-client contract proof. Use the actual Assistant templates against an
// isolated GAIA installation with a deliberately failing, read-only check.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { monitorPlan } from '../../../../../apps/frontend/src/pages/Code/automation/codeAutomation.ts';

async function eventually(read) {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (value) return value;
    await pause(1000);
  }
  throw Error('Automation did not settle');
}

export async function verifyFailure(call, wait) {
  const caps = await call('/code/capabilities');
  assert.equal(caps.statusAlerts, true);
  assert.equal(caps.statusWorkflows, true);
  const active = await call('/code/routines');
  const routine = active.routines.find((r) => r.id === 'monitor-failure');
  const { id, revision } = routine;
  const row = await call('/code/routines', { id, revision, requestId: randomUUID() });
  const finished = await wait(row.id);
  assert.equal(finished.review?.checks[0]?.status, 'failed');
  const recent = (await call('/code/routines')).routines.find((r) => r.id === id).recentRuns[0];
  assert.equal(recent.id, row.id);
  assert.equal(recent.savedChecks, 'failed');
  const plan = monitorPlan({ routineId: id, revision });
  const post = (path, body) => call(path, body, undefined, 'POST', { 'Idempotency-Key': randomUUID() });
  const { watcher } = await post('/watchers', plan.watcher);
  try {
    assert(plan.matches(watcher));
    const { workflow } = await post('/workflows', plan.workflow);
    const path = '/workflows/' + workflow.id;
    const { version } = await post(path + '/versions', { revision: workflow.revision });
    const { execution } = await post(path + '/executions', { version: version.version, input: {} });
    const run = '/workflow-executions/' + execution.id;
    const result = await eventually(async () => {
      const { execution } = await call(run);
      return ['completed', 'failed', 'cancelled'].includes(execution.status) ? execution : null;
    });
    assert.equal(result.status, 'completed');
    assert.equal(result.output.needsAttention, true);
    assert.equal(result.output.savedChecks, 'failed');
    const { steps } = await call(run + '/steps');
    assert(steps.some((s) => s.nodeId === 'notify' && s.status === 'completed'));
    const check = await eventually(async () =>
      (await call('/watchers/' + watcher.id + '/checks')).checks.find((c) => c.status === 'completed'),
    );
    assert.equal(check.decision, 'notify');
    assert.equal(check.deliveryStatus, 'delivered');
    console.log('Watcher result', check.decision, check.deliveryStatus);
    assert.equal((await call('/watchers/' + watcher.id)).watcher.status, 'completed');
    assert.equal((await call('/code/sessions/' + row.id)).version, finished.version);
    console.log(
      'Failed check delivered a one-shot watcher alert and a workflow notification without editing the task',
    );
  } finally {
    await call('/watchers/' + watcher.id, undefined, undefined, 'DELETE');
  }
}
