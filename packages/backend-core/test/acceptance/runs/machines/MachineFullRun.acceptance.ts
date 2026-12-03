import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import type { WorkspaceRun } from '../../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import { completedBoundaries, startBackendProcess } from '../RunRecoveryBackendProcess.ts';
import { calls, workspaceResults } from '../RunRecoveryFixture.ts';
import { startFullRunFaultInfrastructure } from '../FullRunFaultInfrastructure.ts';
import { authenticateMachineRunOwner, waitForMachineCondition } from './MachineRunApi.ts';
import { configureMachineRun } from './MachineRunEnvironment.ts';
import { startMachineRunIngress } from './MachineRunIngress.ts';
import { runMachineRunFaultJourney } from './journeys/MachineRunFaultJourney.ts';
import { runMachineRunApprovalJourney } from './journeys/MachineRunApprovalJourney.ts';
import { runMachineGuiAdmissionJourney } from './journeys/MachineRunGuiAdmissionJourney.ts';
import { registerRetainedMachineRun, type RetainedMachineRunInput } from './RetainedMachineRunRegistration.ts';
import { MachineRunBackupRestore } from './backup/MachineRunBackupRestore.ts';

assert.equal(process.env.GAIA_RUN_MACHINE_FULL_RUN_ACCEPTANCE, 'true');
assert(process.send, 'Run this qualification through its isolated resource owner');
const directory = await mkdtemp(join(tmpdir(), 'gaia-machine-full-run-'));
process.send({ kind: 'directory', directory });
const [configuration] = await once(process, 'message') as [unknown];
assert(configuration && typeof configuration === 'object' && 'kind' in configuration && configuration.kind === 'configure');
const input = configuration as {
  kind: 'configure'; attempt: string; host: string; certificate: string; privateKey: string; image: string; faults?: boolean;
  retainedRegistration?: RetainedMachineRunInput;
  backupRestore?: boolean;
  disk: { mountpoint: string; filesystemUuid: string; minimumAvailableBytes: number }
};
assert(/^[a-f0-9-]{36}$/.test(input.attempt) && /^sha256:[a-f0-9]{64}$/.test(input.image));
// Capture opt-in before disposable environment configuration clears inherited values.
const retainedRegistrationEnabled = process.env.GAIA_RUN_RETAINED_MACHINE_FULL_RUN === 'true';
if (input.retainedRegistration) assert(retainedRegistrationEnabled);
const backupRestoreEnabled = process.env.GAIA_RUN_MACHINE_RESTORE_FULL_RUN === 'true';
if (input.backupRestore) assert(backupRestoreEnabled && input.retainedRegistration);
const infrastructure = await startFullRunFaultInfrastructure(directory);
const reservation = createServer();
await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
const apiPort = (reservation.address() as AddressInfo).port;
await new Promise<void>(resolve => reservation.close(() => resolve()));
const ingress = await startMachineRunIngress({ host: input.host, apiPort, certificate: input.certificate, privateKey: input.privateKey });
let backend: Awaited<ReturnType<typeof startBackendProcess>> | undefined;
let worker: Awaited<ReturnType<typeof startBackendProcess>> | undefined;
let success = false;
const processHistory: Array<{ role: string; pid: number }> = [];
let db = infrastructure.db;
let backupRestore: MachineRunBackupRestore | undefined;
try {
  const environment = await configureMachineRun({
    directory, apiPort, authority: ingress.authority,
    certificate: input.certificate, image: input.image, infrastructure: infrastructure.environment, faults: input.faults
  });
  // Standalone/BullMQ is the supported one-control-plane topology. The API and Run
  // worker are distinct OS processes; this does not claim multi-host distributed mode.
  const apiEnvironment = { GAIA_PROCESS_ROLE: 'combined' };
  const workerEnvironment = { GAIA_PROCESS_ROLE: 'combined', DATABASE_MIGRATIONS_MODE: 'validate' };
  const retainedComputer = input.retainedRegistration ? await registerRetainedMachineRun({
    retained: input.retainedRegistration, explicitlyEnabled: retainedRegistrationEnabled, db, directory, image: input.image, environment,
  }) : undefined;
  backend = await startBackendProcess(false, false, apiEnvironment);
  processHistory.push({ role: 'api', pid: backend.pid });
  const api = await authenticateMachineRunOwner(`http://127.0.0.1:${apiPort}`, environment.INITIAL_OWNER_EMAIL, environment.INITIAL_OWNER_PASSWORD);
  const owner = await db('users').where({ role: 'owner' }).first('id');
  assert(owner?.id, 'The real isolated installation must have an owner');
  const computer = retainedComputer ?? await api.request<{ id: string }>('/computers', { name: `Full Run ${input.attempt}`, profileId: 'native-vm' });
  await writeFile(join(directory, 'agent-config.json'), JSON.stringify({
    version: 1,
    endpoint: `wss://${ingress.authority}/workspace-machines/connect`, caPem: input.certificate,
    disk: input.disk,
    images: { architecture: 'linux/amd64', allowed: { supervisor: [input.image], workload: [input.image] } },
    capacity: { cpuMillis: 2000, memoryBytes: 1_073_741_824 },
  }), { mode: 0o600 });
  if (!retainedComputer) {
    const enrollment = await api.request<{ enrollmentToken: string }>('/workspace-machines/enrollments', { userId: owner.id, computerId: computer.id });
    await writeFile(join(directory, 'enrollment.token'), enrollment.enrollmentToken, { mode: 0o600 });
  }
  process.send!({ kind: 'ready', directory, computerId: computer.id, authority: ingress.authority, apiPid: backend.pid });
  await parentMessage('exercise');
  await waitForMachineCondition(async () => await db('workspace_machine_connections').where({ storageReady: true }).whereNull('closedAt').first('connectionId'), 'Machine storage observation');
  await api.request(`/computers/${computer.id}/operations`, { action: 'start', operationId: randomUUID() });
  worker = await startBackendProcess(false, true, workerEnvironment);
  processHistory.push({ role: 'worker', pid: worker.pid });
  assert.notEqual(backend.pid, worker.pid);
  const start = async (scenario: string, total: number, attachment?: { conversationId: string; workspaceId: string }) => {
    const conversation = attachment ?? await api.request<{ id: string }>('/conversations', { title: `Machine ${scenario}`, model: 'durable-fixture/actions' });
    const conversationId = 'conversationId' in conversation ? conversation.conversationId : conversation.id;
    let toolGroup = scenario.startsWith('workspace') ? 'workspace' : 'durable-fixture-tool';
    if (scenario === 'workspace-gui-denied') toolGroup = 'workspace_gui';
    const run = await api.request('/runs', {
      conversationId, computerId: computer.id,
      model: 'durable-fixture/actions', providerStreamingEnabled: true,
      content: [{ type: 'text', text: JSON.stringify({ scenario, total, next: 0, retainedHome: true, ...(attachment ? { workspaceId: attachment.workspaceId } : {}) }) }],
      tools: [{ name: toolGroup }],
      ...(attachment ? { workspaceIds: [attachment.workspaceId] } : {}),
      execution: { durable: true, maxToolCallRounds: null }
    });
    assert(run.runId);
    return { runId: run.runId, conversationId };
  };
  const deniedGui = await runMachineGuiAdmissionJourney({ api, db, directory, computerId: computer.id, start });
  const first = await start('workspace', 8);
  await waitForMachineCondition(() => completedBoundaries.has(first.runId) ? true : undefined, 'Completed original command');
  assert.deepEqual(calls.get(first.runId), [0, 1, 2, 3]);
  const creation = workspaceResults.get(first.runId)?.find(result => result.round === 0)?.output as { runId: string };
  assert(creation?.runId);
  const workspaceId = creation.runId;
  const original = await api.request<WorkspaceRun>(`/workspaces/runs/${workspaceId}`);
  assert(original.durable && original.storageId && original.stateStorageId);
  await worker.crash();
  worker = undefined;
  await backend.crash();
  backend = undefined;
  backend = await startBackendProcess(true, false, apiEnvironment);
  processHistory.push({ role: 'api-restarted', pid: backend.pid });
  worker = await startBackendProcess(true, true, workerEnvironment);
  processHistory.push({ role: 'worker-restarted', pid: worker.pid });
  await api.waitFor(first.runId, run => run.status === 'completed');
  const outcomes = workspaceResults.get(first.runId)!;
  assert.equal((outcomes.find(result => result.round === 4)?.output as { content: string }).content, 'once\n');
  assert.match((outcomes.find(result => result.round === 5)?.output as { stdout: string }).stdout, /\/workspace\/project\s+once\s+persisted workspace bytes/);
  assert.match((outcomes.find(result => result.round === 5)?.output as { stdout: string }).stdout, /retained workload home bytes\n$/);
  assert.deepEqual(calls.get(first.runId), [0, 1, 2, 3, 4, 5, 6, 7]);
  const publication = outcomes.find(result => result.round === 6)?.output as { artifacts: Array<{ mediaId: string }> };
  assert.equal(publication.artifacts.length, 1);
  const media = await api.request<{ signedUrl: string }>(`/media/${publication.artifacts[0].mediaId}`);
  const artifact = await fetch(media.signedUrl, { signal: AbortSignal.timeout(30_000) });
  assert.equal(artifact.status, 200);
  assert.equal(await artifact.text(), 'persisted workspace bytes');
  await retained(workspaceId);
  if (input.backupRestore) {
    const quiescedPids = { api: backend.pid, worker: worker.pid };
    await worker.shutdown();
    worker = undefined;
    await backend.shutdown();
    backend = undefined;
    await writeFile(join(directory, 'backup-control-plane-processes.json'), JSON.stringify(quiescedPids), { mode: 0o600 });
    await capture('quiesced-before-backup');
    backupRestore = new MachineRunBackupRestore({
      directory, environment, explicitlyEnabled: backupRestoreEnabled,
      postgresContainerId: infrastructure.evidence.postgresContainerId, redisContainerId: infrastructure.evidence.redisContainerId
    });
    db = await backupRestore.restore(db, workspaceId);
    backend = await startBackendProcess(true, false, { ...apiEnvironment, DATABASE_MIGRATIONS_MODE: 'validate' });
    processHistory.push({ role: 'restored-api', pid: backend.pid });
    worker = await startBackendProcess(true, true, workerEnvironment);
    processHistory.push({ role: 'restored-worker', pid: worker.pid });
    await backupRestore.startAgent(workspaceId);
    await authenticateMachineRunOwner(`http://127.0.0.1:${apiPort}`, environment.INITIAL_OWNER_EMAIL, environment.INITIAL_OWNER_PASSWORD);
    const restoredMedia = await api.request<{ signedUrl: string }>(`/media/${publication.artifacts[0].mediaId}`);
    const restoredArtifact = await fetch(restoredMedia.signedUrl, { signal: AbortSignal.timeout(30_000) });
    assert.equal(restoredArtifact.status, 200);
    assert.equal(await restoredArtifact.text(), 'persisted workspace bytes');
    await capture('restored');
  }
  const later = await start('workspace-later', 3, { conversationId: first.conversationId, workspaceId });
  await api.waitFor(later.runId, run => run.status === 'completed');
  assert.equal((workspaceResults.get(later.runId)?.find(result => result.round === 1)?.output as { content: string }).content, 'once\n');
  assert.match((workspaceResults.get(later.runId)?.find(result => result.round === 2)?.output as { stdout: string }).stdout, /retained workload home bytes\n$/);
  await retained(workspaceId);
  const approval = await start('approval', 5);
  await api.waitFor(approval.runId, run => run.statusDetail === 'waiting_for_approval');
  assert.deepEqual(calls.get(approval.runId), [0, 1]);
  const recovery = await api.request(`/runs/${approval.runId}/recovery`);
  assert(recovery.pendingApproval?.approvalRequestId);
  await worker.crash();
  worker = undefined;
  worker = await startBackendProcess(true, true, workerEnvironment);
  processHistory.push({ role: 'approval-worker-restarted', pid: worker.pid });
  assert.equal((await api.request(`/runs/${approval.runId}/execution`)).consumedToolRounds, 3);
  await api.request(`/runs/${approval.runId}/approvals/${recovery.pendingApproval.approvalRequestId}/approve`, {});
  await api.waitFor(approval.runId, run => run.status === 'completed');
  assert.deepEqual(calls.get(approval.runId), [0, 1, 2, 3, 4]);
  const nativeApprovalWorkspaces = await runMachineRunApprovalJourney({
    api, directory, db, computerId: computer.id, start,
    restartControlPlane: async () => {
      assert(worker && backend);
      await worker.crash();
      worker = undefined;
      await backend.crash();
      backend = undefined;
      backend = await startBackendProcess(true, false, apiEnvironment);
      processHistory.push({ role: 'native-approval-api-restarted', pid: backend.pid });
      worker = await startBackendProcess(true, true, workerEnvironment);
      processHistory.push({ role: 'native-approval-worker-restarted', pid: worker.pid });
    }
  });
  const faultWorkspaces = input.faults ? await runMachineRunFaultJourney({
    api, directory, db, computerId: computer.id, start,
    blockRunner: () => ingress.blockRunner(), restoreRunner: () => ingress.restoreRunner(),
    restartWorker: async () => {
      assert(worker);
      await worker.crash();
      worker = undefined;
      worker = await startBackendProcess(true, true, workerEnvironment);
      processHistory.push({ role: 'fault-worker-restarted', pid: worker.pid });
    }
  }) : [];
  const machine = await db('workspace_execution_machines').where({ computerId: computer.id }).first('id');
  await capture('pre-delete');
  process.send!({
    kind: 'capture', workspaceId, nativeApprovalWorkspaces,
    workspaceIds: [workspaceId, ...nativeApprovalWorkspaces, ...faultWorkspaces], computerId: computer.id, machine, processHistory
  });
  await parentMessage('captured');
  for (const id of [workspaceId, ...nativeApprovalWorkspaces, ...faultWorkspaces]) await api.remove(`/workspaces/runs/${id}`);
  await capture('terminal');
  await writeFile(join(directory, 'journey.json'), JSON.stringify({
    status: 'PASS_FULL_RUN_COMPONENT',
    original, first, later, approval, deniedGui, workspaceId, nativeApprovalWorkspaces, faultWorkspaces, computerId: computer.id, machine, processHistory,
    retainedRegistration: retainedComputer ? { ownerId: owner.id, ...retainedComputer, syntheticOriginalLogicalOwner: true, restoredDatabase: false } : undefined,
    backupRestore: backupRestore ? { directory: backupRestore.directory, actualFixtureDatabaseAndCredentialsRestored: true, originalRealUserCredentialsRestored: false } : undefined,
    artifactMediaId: publication.artifacts[0].mediaId, completedCommandNotReplayed: true, terminalAt: new Date().toISOString(),
    limits: ['Standalone control plane with separate API/Run-worker OS processes, not multi-host distributed deployment',
      'Deterministic provider, no vendor requests', 'No GUI, managed Git, 75-minute, remote VM or hosted allocation qualification']
  }, null, 2));
  success = true;
  async function retained(id: string) {
    await waitForMachineCondition(async () => {
      const workspace = await api.request<WorkspaceRun>(`/workspaces/runs/${id}`);
      return workspace.status === 'retained' && !workspace.runnerId ? workspace : undefined;
    }, 'Retained workspace');
  }
} catch (error) {
  await writeFile(join(directory, 'backend-failure.txt'), error instanceof Error ? error.stack ?? error.message : String(error));
  await capture('failure').catch(() => { });
  process.send!({ kind: 'failure', message: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
} finally {
  const drains = await Promise.allSettled([worker?.shutdown(), backend?.shutdown()]);
  const failures = drains.filter(result => result.status === 'rejected');
  if (failures.length) {
    success = false;
    process.exitCode = 1;
    await writeFile(join(directory, 'shutdown-failures.json'), JSON.stringify(failures.map(result => String(result.reason))), { mode: 0o600 });
  }
  await ingress.close();
  await backupRestore?.close(!success);
  await infrastructure.close(!success);
  process.send!({ kind: 'terminal', status: success ? 'PASS_FULL_RUN_COMPONENT' : 'FAILED', directory });
  process.disconnect();
}

async function parentMessage(kind: string): Promise<void> {
  const [message] = await once(process, 'message') as [{ kind?: string }];
  assert.equal(message.kind, kind);
}

async function capture(phase: string): Promise<void> {
  const tables = ['runs', 'run_execution_snapshots', 'run_approval_checkpoints', 'workspace_storage_bindings',
    'workspace_runs', 'workspace_computers', 'workspace_machine_connections', 'workspace_machine_connection_heads',
    'workspace_machine_operations', 'workspace_execution_machines'];
  const rows: Record<string, unknown> = {};
  for (const table of tables) rows[table] = await db.schema.hasTable(table) ? await db(table).select('*') : { missing: true };
  await writeFile(join(directory, `${phase}-sql.json`), JSON.stringify(rows, null, 2), { mode: 0o600 });
}
