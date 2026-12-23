import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Docker from 'dockerode';
import type { WorkspaceRun } from '../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import { completedBoundaries } from './RunRecoveryBackendProcess.ts';
import { calls, workspaceResults } from './RunRecoveryFixture.ts';
import { dockerCommand, readWorkspaceText, readRetainedWorkspaceText } from './AutonomousWorkspaceDocker.ts';
import type { createFaultProxy, startFullRunFaultInfrastructure } from './FullRunFaultInfrastructure.ts';
import type { startProviderFaultServer, ProviderFault } from './FullRunProviderFaultServer.ts';

interface FaultJourney {
  request<T = { status?: string }>(route: string, body?: unknown): Promise<T>;
  start(scenario: string, total: number, maxRounds: number | null): Promise<string>;
  waitForRetainedWorkspace(id: string): Promise<void>;
  restartExecutionProcess(restarted?: boolean): Promise<void>;
  pauseExecutionProcess(): Promise<void>;
  infrastructure: Awaited<ReturnType<typeof startFullRunFaultInfrastructure>>;
  executorProxy: Awaited<ReturnType<typeof createFaultProxy>>;
  providerFaultServer: Awaited<ReturnType<typeof startProviderFaultServer>>;
  directory: string;
  workspaceImage: string;
}

async function until(probe: () => Promise<boolean>, description: string, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (!await probe()) {
    assert(Date.now() < deadline, `Timed out: ${description}`);
    await delay(200);
  }
}

export async function runFullRunFaultJourney(fixture: FaultJourney): Promise<void> {
  for (const boundary of ['before', 'active', 'completed'] as const) {
    await cancelDisconnectedWorkspace(fixture, boundary);
  }
  await cancelAcrossRedisOutage(fixture, false);
  await cancelAcrossRedisOutage(fixture, true);
  for (const fault of ['before-headers', 'partial-stream', 'cancel-headers', 'cancel-stream'] as const) {
    await providerTransportFault(fixture, fault);
  }
}

async function providerTransportFault(fixture: FaultJourney, fault: ProviderFault) {
  const server = fixture.providerFaultServer;
  server.select(fault);
  const initialRequests = server.requests.length;
  const conversation = await fixture.request<{ id: string }>('/conversations', { title: 'Local provider transport fault', model: 'azure/fault-fixture' });
  const { runId } = await fixture.request<{ runId: string }>('/runs', {
    conversationId: conversation.id, model: 'azure/fault-fixture', providerStreamingEnabled: true,
    content: [{ type: 'text', text: 'Respond briefly.' }], tools: [],
    execution: { durable: true, maxToolCallRounds: 2, maxDurationMs: 60_000 },
  });
  await until(async () => server.requests.length > initialRequests, 'production Azure adapter reaches local fault server');
  const cancelling = fault.startsWith('cancel');
  if (cancelling) await fixture.request(`/runs/${runId}/cancel`, {});
  await until(async () => {
    const run = await fixture.request(`/runs/${runId}`);
    assert.notEqual(run.status, 'completed', 'An interrupted provider response is never a successful completion');
    return run.status === (cancelling ? 'cancelled' : 'failed');
  }, `provider ${fault} terminal state`);
  await until(async () => server.requests.slice(initialRequests).every(request => Boolean(request.closedAt)), 'provider connections released');
  const attempts = server.requests.slice(initialRequests);
  assert(attempts.length <= 3, 'SDK retries stay bounded');
  assert.equal(calls.get(runId), undefined, 'No tools executed from an interrupted response');
  await saveSql(fixture, runId, `provider-${fault}`);
  console.log(JSON.stringify({ phase: 'full-run-local-azure-transport', fault, runId, attempts: attempts.length, status: 'PASS', liveAzure: false }));
}

async function cancelDisconnectedWorkspace(fixture: FaultJourney, boundary: 'before' | 'active' | 'completed') {
  const runId = await fixture.start(`workspace-fault-${boundary}`, 3, null);
  await until(async () => Boolean(workspaceResults.get(runId)?.[0]), 'workspace created');
  const workspaceId = (workspaceResults.get(runId)![0].output as { runId: string }).runId;
  const workspace = await fixture.request<WorkspaceRun>(`/workspaces/runs/${workspaceId}`);
  assert(workspace.runnerId && workspace.storageId && workspace.stateStorageId);
  if (boundary === 'active') {
    await until(async () => await readWorkspaceText(workspace.runnerId!, '/workspace/fault-effect.txt') === 'effect\n', 'active shell effect');
  } else {
    await until(async () => completedBoundaries.has(runId), `${boundary} provider barrier`);
  }
  const beforeJournal = await readJournal(workspace, fixture.workspaceImage);
  if (boundary === 'active') assert(beforeJournal.some(record => record.status === 'started'), 'Active execution has a persisted claim');
  await saveSql(fixture, runId, `${boundary}-before`);
  fixture.executorProxy.cut();
  try {
    await fixture.request(`/runs/${runId}/cancel`, {});
    await until(async () => Boolean((await fixture.infrastructure.db('runs').where({ id: runId }).first()).cancelRequestedAt), 'durable cancellation intent');
  } finally { fixture.executorProxy.restore(); }
  await until(async () => (await fixture.request(`/runs/${runId}`)).status === 'cancelled', 'terminal Run cancellation');
  await fixture.waitForRetainedWorkspace(workspaceId);
  const after = await fixture.request<WorkspaceRun>(`/workspaces/runs/${workspaceId}`);
  assert.equal(after.storageId, workspace.storageId);
  assert.equal(after.stateStorageId, workspace.stateStorageId);
  const read = (name: string) => readRetainedWorkspaceText(workspace.storageId!, fixture.workspaceImage, `/workspace/${name}`);
  assert.equal(await read('fault-effect.txt'), boundary === 'before' ? undefined : 'effect\n');
  assert.equal(await read('fault-finished.txt'), boundary === 'completed' ? 'finished\n' : undefined);
  assert.equal(await read('fault-unexpected.txt'), undefined);
  const afterJournal = await readJournal(workspace, fixture.workspaceImage);
  for (const record of beforeJournal.filter(record => record.status === 'completed')) {
    assert.deepEqual(afterJournal.find(afterRecord => afterRecord.id === record.id), record, 'Completed receipts survive cancellation');
  }
  // Restarting the worker must not redispatch any tool for the terminal Run.
  const observedCalls = [...(calls.get(runId) ?? [])];
  await fixture.restartExecutionProcess(true);
  await delay(1500);
  assert.equal((await fixture.request(`/runs/${runId}`)).status, 'cancelled');
  assert.deepEqual(calls.get(runId) ?? [], observedCalls);
  assert.equal(await read('fault-effect.txt'), boundary === 'before' ? undefined : 'effect\n');
  assert.equal(await read('fault-finished.txt'), boundary === 'completed' ? 'finished\n' : undefined);
  assert.equal(await read('fault-unexpected.txt'), undefined);
  assert.deepEqual(await readJournal(workspace, fixture.workspaceImage), afterJournal, 'Worker restart must not replay or alter terminal command receipts');
  await saveSql(fixture, runId, `${boundary}-after`);
  await writeFile(join(fixture.directory, `${boundary}-journal.json`), JSON.stringify({ beforeJournal, afterJournal }, null, 2));
  console.log(JSON.stringify({ phase: 'full-run-executor-disconnection', boundary, runId, workspaceId, status: 'PASS' }));
}

async function cancelAcrossRedisOutage(fixture: FaultJourney, queued: boolean) {
  if (queued) await fixture.pauseExecutionProcess();
  const runId = await fixture.start(queued ? 'rounds' : 'cancel', 3, null);
  if (queued) assert.equal((await fixture.request(`/runs/${runId}`)).status, 'queued');
  else await until(async () => calls.get(runId)?.length === 1, 'active deterministic tool');
  const prefix = queued ? 'redis-queued' : 'redis-active';
  await saveSql(fixture, runId, `${prefix}-before`);
  fixture.infrastructure.redis.cut();
  const requestedAt = new Date().toISOString();
  // Attach rejection handling immediately while the deliberately unavailable request is pending.
  const cancellation = fixture.request(`/runs/${runId}/cancel`, {}).then(
    result => ({ accepted: true, result }), error => ({ accepted: false, error: String(error) }));
  try { await delay(5000); } finally { fixture.infrastructure.redis.restore(); }
  const response = await cancellation;
  const retries: Array<{ at: string; error: string }> = [];
  // Reopening TCP does not synchronously complete the client's reconnect handshake.
  // Retry only the explicitly rejected request, within the same readiness bound.
  try {
    if (!response.accepted) await until(async () => {
      try { await fixture.request(`/runs/${runId}/cancel`, {}); return true; }
      catch (error) {
        const message = String(error);
        if (!message.includes('400 {"error":"Redis is not connected"}')) throw error;
        retries.push({ at: new Date().toISOString(), error: message });
        return false;
      }
    }, 'Redis reconnection accepts the rejected cancellation request');
  } finally {
    await writeFile(join(fixture.directory, `${prefix}-cancellation-response.json`), JSON.stringify({ requestedAt, response, retries }, null, 2));
  }
  await until(async () => (await fixture.request(`/runs/${runId}`)).status === 'cancelled', 'Run cancellation after Redis returns');
  await fixture.restartExecutionProcess(true);
  await delay(1500);
  assert.deepEqual(calls.get(runId) ?? [], queued ? [] : [0], 'Redis loss and recovery must not duplicate the dispatched effect');
  const persisted = await fixture.infrastructure.db('runs').where({ id: runId }).first();
  assert.equal(persisted.status, 'cancelled');
  assert(persisted.cancelRequestedAt);
  await saveSql(fixture, runId, `${prefix}-after`);
  console.log(JSON.stringify({ phase: 'full-run-redis-outage', runId, queued, status: 'PASS', originalRequestAccepted: response.accepted }));
}

async function saveSql(fixture: FaultJourney, runId: string, name: string) {
  const db = fixture.infrastructure.db;
  const snapshot = {
    observedAt: new Date().toISOString(), run: await db('runs').where({ id: runId }).first(),
    checkpoints: await db('run_approval_checkpoints').where({ runId }).select('*'),
    snapshot: await db('run_execution_snapshots').where({ runId }).first(),
  };
  await writeFile(join(fixture.directory, `${name}-sql.json`), JSON.stringify(snapshot, null, 2));
}

interface CommandReceipt { id: string; status: string; [key: string]: unknown }
async function readJournal(workspace: WorkspaceRun, image: string): Promise<CommandReceipt[]> {
  assert.equal(workspace.stateStorageId, `gaia-workspace-private-${workspace.id}`);
  const name = `gaia-fault-journal-${randomUUID()}`;
  try {
    const output = await dockerCommand(['run', '--name', name, '--network', 'none', '--read-only',
      '--mount', `type=volume,src=${workspace.stateStorageId},dst=/state,readonly`, '--entrypoint', 'node', image, '-e',
      "const fs=require('node:fs');const p='/state/commands';process.stdout.write(JSON.stringify(fs.existsSync(p)?fs.readdirSync(p).filter(n=>n.endsWith('.json')&&n!=='working-directory.json').map(n=>JSON.parse(fs.readFileSync(p+'/'+n,'utf8'))):[]))"]);
    return JSON.parse(output) as CommandReceipt[];
  } finally { await dockerCommand(['rm', '-f', name]); }
}

/** Stop only exact fixture-owned executor containers, retaining volumes and SQL on failure. */
export async function preserveFaultWorkspaces(directory: string, infrastructure?: FaultJourney['infrastructure']): Promise<void> {
  const docker = new Docker();
  const observedIds = [...workspaceResults.values()].flatMap(results => results
    .filter(result => result.toolName === 'workspace_run_start').map(result => (result.output as { runId: string }).runId));
  const persisted = infrastructure && await infrastructure.db.schema.hasTable('workspace_runs')
    ? await infrastructure.db('workspace_runs').select('id') as Array<{ id: string }> : [];
  const workspaceIds = [...new Set([...observedIds, ...persisted.map(row => row.id)])];
  const preserved: string[] = [];
  for (const container of await docker.listContainers({ all: true })) {
    if (!workspaceIds.some(id => /^[a-f0-9-]{36}$/.test(id)
      && container.Names.some(name => new RegExp(`^/gaia-workspace-${id}-[0-9]+(?:-workload)?$`).test(name)))) continue;
    if (container.State === 'running') await docker.getContainer(container.Id).stop({ t: 5 });
    preserved.push(container.Id);
  }
  await writeFile(join(directory, 'preserved-workspaces.json'), JSON.stringify({ workspaceIds, containerIds: preserved }, null, 2));
  if (infrastructure) {
    const snapshot = await dockerCommand(['exec', infrastructure.evidence.postgresContainerId,
      'pg_dump', '-U', 'gaia_acceptance', infrastructure.evidence.database]);
    await writeFile(join(directory, 'failure.sql'), snapshot);
  }
}
