import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { WorkspaceRun } from '../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import type { AutonomousBackendProcess } from './AutonomousBackendProcess.ts';
import { dockerCommand, readWorkspaceText, readRetainedWorkspaceText } from './AutonomousWorkspaceDocker.ts';
import { readAutonomousWorkspaceMarker } from './AutonomousWorkspaceMarker.ts';

interface FaultRunView {
  status?: string;
  statusDetail?: string;
  uncertainToolCallIds?: string[];
}

export interface AutonomousFaultEnvironment {
  request<T>(route: string, body?: unknown, method?: string): Promise<T>;
  startRun(conversationId: string, text: string, workspaceId?: string): Promise<string>;
  backend: AutonomousBackendProcess;
  conversationId: string;
  workspaceId: string;
  image: string;
}

async function waitFor<T>(read: () => Promise<T>, accepted: (value: T) => boolean, label: string): Promise<T> {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    const value = await read();
    if (accepted(value)) return value;
    await delay(500);
  }
  throw new Error(`Timed out: ${label}`);
}

async function waitForMarker(environment: AutonomousFaultEnvironment, runId: string, name: string): Promise<WorkspaceRun> {
  return waitFor(() => readAutonomousWorkspaceMarker(runId, `/workspace/${name}`, {
    getWorkspace: () => environment.request<WorkspaceRun>(`/workspaces/runs/${environment.workspaceId}`),
    readText: readWorkspaceText,
  }), value => Boolean(value.text), name).then(value => value.workspace);
}

export async function verifyModelCommandCancellation(environment: AutonomousFaultEnvironment) {
  await environment.backend.clearBarriers();
  const command = `node -e "const fs=require('node:fs');fs.writeFileSync('cancellation.started',String(process.pid));setInterval(()=>fs.writeFileSync('cancellation.heartbeat',String(Date.now())),200)"`;
  const runId = await environment.startRun(environment.conversationId,
    `Use attached workspace ${environment.workspaceId}. For a cancellation check, execute this exact harmless local command with workspace_exec, async:false: ${command}. Do not create a new workspace or call confirm_verification. Wait for its result.`, environment.workspaceId);
  await waitForMarker(environment, runId, 'cancellation.started');
  const workspace = await waitForMarker(environment, runId, 'cancellation.heartbeat');
  assert(workspace.storageId);
  await environment.request(`/runs/${runId}/cancel`, {});
  await waitFor(() => environment.request<FaultRunView>(`/runs/${runId}`), value => value.status === 'cancelled', 'cancelled model Run');
  await waitFor(() => environment.request<WorkspaceRun>(`/workspaces/runs/${workspace.id}`), value => value.status === 'retained' && !value.runnerId, 'cancelled compute stopped');
  const before = await readRetainedWorkspaceText(workspace.storageId, environment.image, '/workspace/cancellation.heartbeat');
  assert(before && /^\d+$/.test(before), 'The process must write an actual heartbeat before cancellation');
  await delay(1500);
  const after = await readRetainedWorkspaceText(workspace.storageId, environment.image, '/workspace/cancellation.heartbeat');
  assert.equal(after, before, 'Cancelled process must stop modifying the retained volume');
  return { runId, cancelled: true, computeStopped: true, heartbeatStopped: true };
}

export async function verifyUncertainModelCommand(environment: AutonomousFaultEnvironment) {
  await environment.backend.clearBarriers();
  const command = `node -e "const fs=require('node:fs');fs.appendFileSync('uncertain.started','started\\n');setTimeout(()=>fs.writeFileSync('uncertain.finished','done'),120000)"`;
  const runId = await environment.startRun(environment.conversationId,
    `Use attached workspace ${environment.workspaceId}. Execute this exact local operation with workspace_exec, async:false: ${command}. It must run once only. Do not create another workspace, retry it, or call confirm_verification. Wait for its result.`, environment.workspaceId);
  const workspace = await waitForMarker(environment, runId, 'uncertain.started');
  assert(workspace.runnerId && workspace.storageId);
  await dockerCommand(['rm', '-f', workspace.runnerId]);
  await environment.backend.reconcile();
  const run = await waitFor(() => environment.request<FaultRunView>(`/runs/${runId}`), value => value.statusDetail === 'waiting_for_recovery', 'uncertain command recovery pause');
  const execution = await environment.request<FaultRunView>(`/runs/${runId}/execution`);
  assert((execution.uncertainToolCallIds?.length ?? 0) >= 1);
  await assert.rejects(environment.request(`/runs/${runId}/resume`, {}), /409.*run_recovery_unresolved/);
  const markers = await readRetainedWorkspaceText(workspace.storageId, environment.image, '/workspace/uncertain.started');
  assert.equal(markers, 'started\n', 'An uncertain side effect must not be repeated');
  assert.equal(await readRetainedWorkspaceText(workspace.storageId, environment.image, '/workspace/uncertain.finished'), undefined);
  await environment.request(`/runs/${runId}/cancel`, {});
  await waitFor(() => environment.request<FaultRunView>(`/runs/${runId}`), value => value.status === 'cancelled', 'cancelled uncertain Run');
  await waitFor(() => environment.request<WorkspaceRun>(`/workspaces/runs/${workspace.id}`),
    value => value.status === 'retained' && !value.runnerId, 'uncertain Run compute stopped');
  return { runId, status: run.statusDetail, uncertainToolCallIds: execution.uncertainToolCallIds, replayPrevented: true, unresolvedResumeRejected: true };
}
