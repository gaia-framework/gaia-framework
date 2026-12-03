import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Knex } from 'knex';
import { calls, workspaceResults } from '../../RunRecoveryFixture.ts';
import { waitForMachineCondition, type authenticateMachineRunOwner } from '../MachineRunApi.ts';
import { probeMachineRunGuest, type MachineRunFileProbe } from '../MachineRunGuestProbe.ts';

interface MachineApprovalJourney {
  api: Awaited<ReturnType<typeof authenticateMachineRunOwner>>;
  directory: string; db: Knex; computerId: string;
  start(scenario: string, total: number): Promise<{ runId: string }>;
  restartControlPlane(): Promise<void>;
}

/** Exercises the production workspace function and its saved native approval, not a fixture action. */
export async function runMachineRunApprovalJourney(fixture: MachineApprovalJourney): Promise<string[]> {
  const approved = await pendingWorkspaceWrite(fixture);
  await fixture.restartControlPlane();
  const recovered = await fixture.api.request(`/runs/${approved.runId}/recovery`);
  assert.equal(recovered.pendingApproval?.approvalRequestId, approved.approvalRequestId);
  await assertStillPending(fixture, approved);
  const invalidRequests = await rejectForgedApprovals(fixture, approved);
  await assertStillPending(fixture, approved);
  await fixture.api.request(`/runs/${approved.runId}/approvals/${approved.approvalRequestId}/approve`, {});
  await fixture.api.waitFor(approved.runId, run => run.status === 'completed');
  await assertRetained(fixture, approved.workspaceId);
  const expected = { exists: true, content: 'owner approved native workspace bytes\n' };
  assert.deepEqual(await readApprovedFile(approved.workspaceId), expected);
  const commands = await probeMachineRunGuest<unknown[]>(approved.workspaceId, 'journal');
  assert.equal(commands.length, 2, 'Exactly one native write and one read may execute');
  const completed = workspaceResults.get(approved.runId)!;
  assert.equal(completed.filter(row => row.round === 1 && row.toolName === 'workspace_write_file').length, 1);
  assert.equal((completed.find(row => row.round === 2)?.output as { content: string }).content, expected.content);
  const cancelled = await pendingWorkspaceWrite(fixture);
  await fixture.api.request(`/runs/${cancelled.runId}/cancel`, {});
  await waitForMachineCondition(async () => (await fixture.api.request(`/runs/${cancelled.runId}`)).status === 'cancelled' ? true : undefined, 'Pending native approval cancellation');
  await assertRetained(fixture, cancelled.workspaceId);
  await fixture.restartControlPlane();
  assert.deepEqual(await readApprovedFile(cancelled.workspaceId), { exists: false });
  assert.deepEqual(await probeMachineRunGuest(cancelled.workspaceId, 'journal'), []);
  assert.deepEqual(await probeMachineRunGuest(approved.workspaceId, 'journal'), commands);
  await writeFile(join(fixture.directory, 'native-approval.json'), JSON.stringify({ approved, cancelled,
    invalidRequests, commands, file: expected, terminal: await fixture.db('runs').whereIn('id', [approved.runId, cancelled.runId]).select('*'),
    requests: await fixture.db('run_approval_requests').whereIn('runId', [approved.runId, cancelled.runId]).select('*'),
    checkpoints: await fixture.db('run_approval_checkpoints').whereIn('runId', [approved.runId, cancelled.runId]).select('*'),
  }, null, 2), { mode: 0o600 });

  return [approved.workspaceId, cancelled.workspaceId];
}

async function pendingWorkspaceWrite(fixture: MachineApprovalJourney) {
  const { runId } = await fixture.start('workspace-approval', 3);
  await fixture.api.waitFor(runId, run => run.statusDetail === 'waiting_for_approval');
  const created = workspaceResults.get(runId)?.find(row => row.round === 0)?.output as { runId?: string };
  assert(created?.runId);
  const recovery = await fixture.api.request(`/runs/${runId}/recovery`);
  assert(recovery.pendingApproval?.approvalRequestId);
  await writeFile(join(fixture.directory, 'guest-probe-workspaces.json'), JSON.stringify(await fixture.db('workspace_runs')
    .where({ computerId: fixture.computerId }).select('id', 'computerId', 'userId')), { mode: 0o600 });
  const pending = { runId, workspaceId: created.runId, approvalRequestId: recovery.pendingApproval.approvalRequestId };
  await assertStillPending(fixture, pending);

  return pending;
}

async function assertStillPending(fixture: MachineApprovalJourney, pending: { runId: string; workspaceId: string }) {
  assert.deepEqual(calls.get(pending.runId), [0], 'The native write must not execute before owner approval');
  assert.deepEqual(await readApprovedFile(pending.workspaceId), { exists: false });
  assert.deepEqual(await probeMachineRunGuest(pending.workspaceId, 'journal'), [], 'No protected execution claim before approval');
  assert.equal((await fixture.api.request(`/runs/${pending.runId}`)).statusDetail, 'waiting_for_approval');
}

async function rejectForgedApprovals(fixture: MachineApprovalJourney, pending: { runId: string; approvalRequestId: string }) {
  const results: Array<{ runId: string; approvalRequestId: string; rejected: true }> = [];
  for (const binding of [{ runId: randomUUID(), approvalRequestId: pending.approvalRequestId },
    { runId: pending.runId, approvalRequestId: randomUUID() }]) {
    await assert.rejects(fixture.api.request(`/runs/${binding.runId}/approvals/${binding.approvalRequestId}/approve`, {}), /: 400 /);
    results.push({ ...binding, rejected: true });
  }
  return results;
}

async function assertRetained(fixture: MachineApprovalJourney, workspaceId: string) {
  await waitForMachineCondition(async () => {
    const row = await fixture.db('workspace_runs').where({ id: workspaceId }).first();
    return row?.status === 'retained' && !row.runnerId ? true : undefined;
  }, 'Native approval workspace retained');
}

function readApprovedFile(workspaceId: string) {
  return probeMachineRunGuest<MachineRunFileProbe>(workspaceId, 'approved-file');
}
