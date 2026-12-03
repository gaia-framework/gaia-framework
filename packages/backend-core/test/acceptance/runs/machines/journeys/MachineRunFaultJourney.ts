import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Knex } from 'knex';
import type { WorkspaceRun } from '../../../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import { calls, workspaceResults } from '../../RunRecoveryFixture.ts';
import { completedBoundaries } from '../../RunRecoveryBackendProcess.ts';
import { waitForMachineCondition, type authenticateMachineRunOwner } from '../MachineRunApi.ts';
import { probeMachineRunGuest, type MachineRunFileProbe } from '../MachineRunGuestProbe.ts';

interface ProtectedCommandReceipt { id: string; status: string; response?: unknown }
interface MachineFaultJourney {
  api: Awaited<ReturnType<typeof authenticateMachineRunOwner>>;
  computerId: string; directory: string; db: Knex;
  start(scenario: string, total: number): Promise<{ runId: string }>;
  restartWorker(): Promise<void>;
  blockRunner(): void; restoreRunner(): void;
}

export async function runMachineRunFaultJourney(fixture: MachineFaultJourney): Promise<string[]> {
  const workspaces: string[] = [];
  for (const boundary of ['before', 'active', 'completed', 'executor-loss'] as const) {
    workspaces.push(await cancelAtMachineBoundary(fixture, boundary));
  }
  return workspaces;
}

async function cancelAtMachineBoundary(fixture: MachineFaultJourney, boundary: 'before' | 'active' | 'completed' | 'executor-loss'): Promise<string> {
  const scenario = boundary === 'executor-loss' ? 'active' : boundary;
  const { runId } = await fixture.start(`workspace-fault-${scenario}`, 3);
  await waitForMachineCondition(() => workspaceResults.get(runId)?.[0], 'Fault workspace creation');
  const workspaceId = (workspaceResults.get(runId)![0].output as { runId: string }).runId;
  const workspace = await fixture.api.request<WorkspaceRun>(`/workspaces/runs/${workspaceId}`);
  assert.equal(workspace.computerId, fixture.computerId);
  // The resource owner checks this captured binding before every privileged probe.
  await writeFile(join(fixture.directory, 'guest-probe-workspaces.json'), JSON.stringify(await fixture.db('workspace_runs')
    .where({ computerId: fixture.computerId }).select('id', 'computerId', 'userId')), { mode: 0o600 });
  const read = (probe: 'effect' | 'finished' | 'unexpected') => probeMachineRunGuest<MachineRunFileProbe>(workspaceId, probe);
  if (scenario === 'active') {
    await waitForMachineCondition(async () => (await read('effect')).content === 'effect\n' ? true : undefined, 'Active original command effect');
  } else {
    await waitForMachineCondition(() => completedBoundaries.has(runId) ? true : undefined, 'Controlled cancellation boundary');
  }
  const before = await probeMachineRunGuest<ProtectedCommandReceipt[]>(workspaceId, 'journal');
  if (scenario === 'active') assert(before.some(row => row.status === 'started'));
  await interruptMachine(fixture, boundary, workspaceId, runId);
  fixture.blockRunner();
  try {
    await fixture.api.request(`/runs/${runId}/cancel`, {});
    const run = await fixture.db('runs').where({ id: runId }).first();
    assert(run.cancelRequestedAt, 'Cancellation intent is persisted while the runner is disconnected');
  } finally { fixture.restoreRunner(); }
  await waitForMachineCondition(async () => (await fixture.api.request(`/runs/${runId}`)).status === 'cancelled' ? true : undefined, 'Terminal cancellation');
  await waitForMachineCondition(async () => {
    const retained = await fixture.api.request<WorkspaceRun>(`/workspaces/runs/${workspaceId}`);
    return retained.status === 'retained' && !retained.runnerId ? retained : undefined;
  }, 'Owned writer stopped and workspace retained');
  assert.deepEqual(await read('effect'), scenario === 'before' ? { exists: false } : { exists: true, content: 'effect\n' });
  assert.deepEqual(await read('finished'), boundary === 'completed' ? { exists: true, content: 'finished\n' } : { exists: false });
  assert.deepEqual(await read('unexpected'), { exists: false });
  const after = await probeMachineRunGuest<ProtectedCommandReceipt[]>(workspaceId, 'journal');
  const physicalFences = await probeMachineRunGuest(workspaceId, 'fences');
  for (const row of before.filter(record => record.status === 'completed')) assert.deepEqual(after.find(record => record.id === row.id), row);
  const observedCalls = [...(calls.get(runId) ?? [])];
  await fixture.restartWorker();
  await delay(1000);
  assert.equal((await fixture.api.request(`/runs/${runId}`)).status, 'cancelled');
  assert.deepEqual(calls.get(runId) ?? [], observedCalls);
  assert.deepEqual(await probeMachineRunGuest(workspaceId, 'journal'), after);
  await probeMachineRunGuest(workspaceId, 'release');
  await delay(500);
  assert.deepEqual(await read('finished'), boundary === 'completed' ? { exists: true, content: 'finished\n' } : { exists: false }, 'No orphan command finishes after its barrier is released');
  await writeFile(join(fixture.directory, `fault-${boundary}.json`), JSON.stringify({ boundary, runId, workspaceId,
    original: workspace, before, after, physicalFences, observedCalls, terminal: await fixture.db('runs').where({ id: runId }).first(),
    checkpoints: await fixture.db('run_approval_checkpoints').where({ runId }).select('*') }, null, 2), { mode: 0o600 });

  return workspaceId;
}

async function interruptMachine(fixture: MachineFaultJourney, boundary: string, workspaceId: string, runId: string): Promise<void> {
  if (boundary === 'active') {
    const previous = await fixture.db('workspace_machine_connections').max('generation as generation').first();
    await probeMachineRunGuest(workspaceId, 'restart-agent');
    await waitForMachineCondition(async () => await fixture.db('workspace_machine_connections').whereNull('closedAt')
      .where({ storageReady: true }).where('generation', '>', Number(previous?.generation)).first('connectionId'), 'Agent restart with current storage observation');
  }
  if (boundary !== 'executor-loss') return;
  await probeMachineRunGuest(workspaceId, 'kill-workload');
  await waitForMachineCondition(async () => {
    const run = await fixture.api.request(`/runs/${runId}`);
    assert.notEqual(run.status, 'completed');
    return run.statusDetail === 'waiting_for_recovery' || run.status === 'failed' ? run : undefined;
  }, 'Uncertain command cannot become successful completion');
}
