import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import type { WorkspaceRun, WorkspaceRunPage } from '../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import type { PendingRunApproval } from '../../../src/core/domain/models/runs/RunApproval.js';
import { configureAutonomousEnvironment } from './AutonomousRunEnvironment.ts';
import { archivedToolReportHistory } from './AutonomousContextProfiles.ts';
import { AutonomousBackendProcess } from './AutonomousBackendProcess.ts';
import { startAutonomousSoakInfrastructure } from './AutonomousSoakInfrastructure.ts';
import { AUTONOMOUS_TASK_HISTORY } from './AutonomousWorkspaceTask.ts';
import { dockerCommand, readWorkspaceText, readRetainedWorkspaceText, seedAutonomousProject, verifyAutonomousProject, writableWorkload } from './AutonomousWorkspaceDocker.ts';
import { autonomousCompletionInstructions, verifyAutonomousResult } from './AutonomousWorkspaceResults.ts';
import { SOAK_DRIVER_PATH, SOAK_PROGRESS_PATH, SOAK_RESULT_PATH, createSoakWorkloadSource, expectedSoakDigest } from './AutonomousSoakWorkload.ts';
import { readCompletedSoakCommand } from './AutonomousSoakCommandState.ts';
import { assertAutonomousTransportSucceeded } from './AutonomousVendorTransport.ts';
import { autonomousSoakSettings, spacedCredentialRenewals } from './AutonomousSoakSettings.ts';
import { createAcceptanceBrowserSession } from '../support/AcceptanceBrowserSession.ts';

interface RunState {
  runId?: string;
  status?: string;
  statusDetail?: string;
  errorMessage?: string;
  consumedToolRounds?: number;
  compactions?: number;
  pendingApproval?: PendingRunApproval;
}

interface Progress {
  startedAt: number;
  observedAt: number;
  elapsedMs: number;
  samples: number;
  digest: string;
  finished: boolean;
  checkpoints: number;
}

assert.equal(process.env.GAIA_AUTONOMOUS_SOAK_ACCEPTANCE, 'true', 'Explicit paid soak opt-in is required');
assert.equal(process.env.GAIA_AUTONOMOUS_CONTEXT_PROFILE, 'model-window', 'Use the intended large model-window profile');
const settings = autonomousSoakSettings(process.env.GAIA_AUTONOMOUS_SOAK_SMOKE === 'true',
  process.env.GAIA_AUTONOMOUS_SOAK_DURATION_MINUTES, process.env.GAIA_AUTONOMOUS_SOAK_MINIMUM_RENEWALS);
const { smoke, durationMs } = settings;
const image = process.env.WORKSPACE_EXECUTOR_TEST_IMAGE;
assert(image, 'Select the unchanged qualified executor image');
const expectedImageId = process.env.WORKSPACE_EXECUTOR_EXPECTED_IMAGE_ID;
assert(!expectedImageId || /^sha256:[a-f0-9]{64}$/.test(expectedImageId), 'Use a complete expected Docker image identity');
const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const liveEvidenceFile = join(root, 'out/validation', `autonomous-soak-live-${process.pid}.json`);
const directory = await mkdtemp(join(tmpdir(), 'gaia-autonomous-soak-'));
const evidence: Record<string, unknown> = { startedAt: new Date().toISOString(), smoke, durationMs, image, settings, liveEvidenceFile };
const processes: AutonomousBackendProcess[] = [];
const handled = new Set<string>();
const boundaryObservedAt = new Map<string, number>();
let infrastructure: Awaited<ReturnType<typeof startAutonomousSoakInfrastructure>> | undefined;
let api: AutonomousBackendProcess | undefined;
let worker: AutonomousBackendProcess | undefined;
let request: ReturnType<typeof createAcceptanceBrowserSession> extends Promise<infer T> ? T : never;
let workspace: WorkspaceRun | undefined;
let runId: string | undefined;
let apiRestarted = false;
let workerRestarted = false;
let executorReplaced = false;
let approved = false;
let seeded = false;
let driverHash = '';
let base = '';
let firstProgressObservedAt: number | undefined;
const samples: Progress[] = [];

async function persistLiveEvidence(): Promise<void> {
  await mkdir(join(root, 'out/validation'), { recursive: true });
  const pending = `${liveEvidenceFile}.pending`;
  await writeFile(pending, JSON.stringify({ ...evidence, observedAt: new Date().toISOString(), processId: process.pid }, null, 2));
  await rename(pending, liveEvidenceFile);
}

async function waitFor<T>(read: () => Promise<T>, accept: (value: T) => boolean, label: string, timeoutMs = 120_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (accept(value)) return value;
    await delay(500);
  }
  throw new Error(`Timed out: ${label}`);
}

async function startProcess(isWorker: boolean): Promise<AutonomousBackendProcess> {
  assert(infrastructure);
  const candidate = new AutonomousBackendProcess(isWorker ? Array.from({ length: 100 }, (_, index) => index + 2) : [], {
    environment: isWorker ? infrastructure.workerEnvironment : infrastructure.apiEnvironment,
  });
  processes.push(candidate);
  await candidate.ready();
  if (isWorker) worker = candidate; else api = candidate;
  return candidate;
}

async function findWorkspace(): Promise<WorkspaceRun | undefined> {
  const matches = (await listOwnedWorkspaces()).filter(item => item.parentRunId === runId);
  assert(matches.length <= 1, 'The model must use exactly one workspace');
  return matches[0];
}

async function listOwnedWorkspaces(): Promise<WorkspaceRun[]> {
  const inventory: WorkspaceRun[] = [];
  let cursor: string | undefined;
  const visited = new Set<string>();
  do {
    const page = await request<WorkspaceRunPage>(`/workspaces/runs?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    inventory.push(...page.workspaces);
    cursor = page.nextCursor;
    assert(!cursor || !visited.has(cursor), 'Owner workspace pagination must advance');
    if (cursor) visited.add(cursor);
  } while (cursor);
  evidence.ownedResources = inventory.map(item => ({ id: item.id, runnerId: item.runnerId,
    storageId: item.storageId, stateStorageId: item.stateStorageId, parentRunId: item.parentRunId }));
  return inventory;
}

async function verifyRunnerImage(runnerId: string): Promise<void> {
  const identity = (await dockerCommand(['inspect', runnerId, '--format', '{{.Image}}'])).trim();
  assert.equal(identity, evidence.imageIdentity, 'Executors must retain the originally selected image');
}

async function seedProject(): Promise<void> {
  assert(workspace?.runnerId);
  await verifyRunnerImage(workspace.runnerId);
  await seedAutonomousProject(workspace.runnerId);
  const source = createSoakWorkloadSource(durationMs);
  driverHash = createHash('sha256').update(source).digest('hex');
  await dockerCommand(['exec', '-i', await writableWorkload(workspace.runnerId), 'node', '--input-type=module', '-'], `
import { mkdir, writeFile } from 'node:fs/promises';
await mkdir('.qualification', { recursive: true });
await writeFile(${JSON.stringify(SOAK_DRIVER_PATH)}, ${JSON.stringify(source)});
`);
  seeded = true;
  evidence.workspaceId = workspace.id;
  evidence.initialGeneration = workspace.generation;
  evidence.driverSha256 = driverHash;
}

async function observeProgress(): Promise<Progress | undefined> {
  if (!workspace?.runnerId) return undefined;
  const text = await readWorkspaceText(workspace.runnerId, `/workspace/${SOAK_PROGRESS_PATH}`);
  if (!text) return undefined;
  const progress = JSON.parse(text) as Progress;
  assert(Number.isSafeInteger(progress.samples) && progress.samples > 0);
  firstProgressObservedAt ??= Date.now();
  const previous = samples.at(-1);
  if (!previous || progress.samples > previous.samples) {
    samples.push(progress);
    evidence.workloadProgress = { first: samples[0], latest: progress, observations: samples.length };
    if (samples.length === 1 || samples.length % 30 === 0 || progress.finished) {
      console.log(JSON.stringify({ kind: 'soak-progress', elapsedMs: progress.elapsedMs, samples: progress.samples,
        workerRestarted, apiRestarted, finished: progress.finished }));
    }
  }
  return progress;
}

async function restartProcess(isWorker: boolean): Promise<void> {
  assert(api && worker && runId);
  const before = await request<RunState>(`/runs/${runId}/execution`);
  await (isWorker ? worker : api).stop(true);
  await startProcess(isWorker);
  const after = await request<RunState>(`/runs/${runId}/execution`);
  assert((after.consumedToolRounds ?? 0) >= (before.consumedToolRounds ?? 0));
  assert((after.compactions ?? 0) >= (before.compactions ?? 0));
  evidence[isWorker ? 'workerRestart' : 'apiRestart'] = { observedAt: new Date().toISOString(), before, after };
  if (isWorker) workerRestarted = true; else apiRestarted = true;
}

async function replaceCompletedExecutor(): Promise<void> {
  assert(api && workspace?.runnerId && workspace.storageId);
  evidence.completedCommand = await waitFor(() => readCompletedSoakCommand(workspace!.runnerId!),
    value => value !== undefined, 'the persisted async command result before executor replacement');
  const before = workspace;
  await dockerCommand(['rm', '-f', workspace.runnerId]);
  await api.reconcile();
  workspace = await waitFor(() => request<WorkspaceRun>(`/workspaces/runs/${before.id}`),
    value => value.status === 'running' && (value.generation ?? 0) > (before.generation ?? 0), 'replacement after completed workload');
  assert.equal(workspace.storageId, before.storageId);
  await verifyRunnerImage(workspace.runnerId!);
  const final = await readWorkspaceText(workspace.runnerId!, `/workspace/${SOAK_RESULT_PATH}`);
  assert(final && (JSON.parse(final) as Progress).finished);
  executorReplaced = true;
  evidence.executorReplacement = { previousGeneration: before.generation, generation: workspace.generation, storageId: workspace.storageId };
}

async function handleBoundary(progress: Progress | undefined): Promise<void> {
  assert(worker);
  const current = worker;
  const index = processes.indexOf(current);
  const boundary = current.observations.find(item => item.kind === 'model-boundary' && !handled.has(`${index}:${item.ordinal}`));
  if (!boundary?.ordinal) return;
  const key = `${index}:${boundary.ordinal}`;
  if (shouldPaceBoundary(key, progress)) return;
  handled.add(key);
  if (!seeded && workspace?.runnerId) {
    await seedProject();
  } else if (progress && !workerRestarted && (smoke || progress.elapsedMs >= 25 * 60_000)) {
    await restartProcess(true);
    return;
  } else if (progress && !apiRestarted && (smoke || progress.elapsedMs >= 40 * 60_000)) {
    await restartProcess(false);
  } else if (progress?.finished && !executorReplaced) {
    await replaceCompletedExecutor();
  }
  current.release(boundary.ordinal);
}

function shouldPaceBoundary(key: string, progress: Progress | undefined): boolean {
  if (smoke || !progress || progress.finished) return false;
  const observedAt = boundaryObservedAt.get(key) ?? Date.now();
  boundaryObservedAt.set(key, observedAt);
  return Date.now() - observedAt < settings.modelPacingMs;
}

async function approveFinalVerification(state: RunState): Promise<void> {
  if (state.statusDetail !== 'waiting_for_approval' || approved) return;
  const progress = await observeProgress();
  assert(progress?.finished, 'The approval must wait until the workload finishes');
  if (!workerRestarted) await restartProcess(true);
  if (!apiRestarted) await restartProcess(false);
  if (!executorReplaced) await replaceCompletedExecutor();
  assert(workspace?.storageId && runId && executorReplaced);
  evidence.independentVerification = await verifyAutonomousProject(workspace.storageId, image!, 1);
  await verifyWorkloadReceipt();
  const recovery = await request<RunState>(`/runs/${runId}/recovery`);
  assert(recovery.pendingApproval?.approvalRequestId);
  assert.deepEqual(recovery.pendingApproval.gatedToolCalls.map(call => ({
    name: call.toolName, arguments: call.displayArguments?.value,
  })), [{ name: 'confirm_verification', arguments: { reportPath: SOAK_RESULT_PATH } }],
  'Approval must cover the exact completed report');
  assert.equal(processes.flatMap(item => item.observations).filter(item => item.kind === 'approved-operation').length, 0);
  await request(`/runs/${runId}/approvals/${recovery.pendingApproval.approvalRequestId}/approve`, {});
  approved = true;
}

async function verifyWorkloadReceipt(): Promise<void> {
  assert(workspace?.storageId);
  const result = await readRetainedWorkspaceText(workspace.storageId, image!, `/workspace/${SOAK_RESULT_PATH}`);
  const source = await readRetainedWorkspaceText(workspace.storageId, image!, `/workspace/${SOAK_DRIVER_PATH}`);
  const starts = await readRetainedWorkspaceText(workspace.storageId, image!, '/workspace/.qualification/soak-starts.jsonl');
  assert(result && source && starts);
  const launches = starts.trim().split('\n').map(line => JSON.parse(line) as { pid: number; startedAt: number });
  assert.equal(launches.length, 1, 'The async stream must not restart after worker/backend recovery');
  assert(Number.isSafeInteger(launches[0].pid) && Number.isSafeInteger(launches[0].startedAt));
  assert.equal(createHash('sha256').update(source).digest('hex'), driverHash);
  const receipt = JSON.parse(result) as Progress;
  assert(receipt.finished && receipt.elapsedMs >= durationMs);
  assert(firstProgressObservedAt !== undefined && Date.now() - firstProgressObservedAt >= durationMs - 10_000,
    'The host clock must independently observe the requested workload duration');
  assert.equal(receipt.digest, expectedSoakDigest(receipt.samples));
  assert(samples.length >= (smoke ? 1 : 100), 'The host must observe incremental real work during the soak');
  evidence.workloadReceipt = receipt;
  evidence.hostElapsedSinceFirstProgressMs = Date.now() - firstProgressObservedAt;
}

async function runScenario(): Promise<void> {
  const configured = await configureAutonomousEnvironment(root, directory, image!);
  base = configured.base;
  infrastructure = await startAutonomousSoakInfrastructure();
  const historyFile = join(directory, 'history.json');
  const archive = archivedToolReportHistory(smoke ? 0 : 280);
  await writeFile(historyFile, JSON.stringify([...AUTONOMOUS_TASK_HISTORY,
    ...(archive.length ? [{ role: 'assistant', content: archive.map(item => item.content).join('\n\n') }] : [])]));
  Object.assign(process.env, configured.environment, infrastructure.environment, {
    GAIA_AUTONOMOUS_HISTORY_FILE: historyFile, GAIA_AUTONOMOUS_SOAK_ACCEPTANCE: 'true',
    GAIA_AUTONOMOUS_BACKEND_LIFETIME_MS: String(settings.deadlineMs + 10 * 60_000),
  });
  evidence.model = configured.modelRoute;
  evidence.context = configured.context;
  evidence.infrastructure = infrastructure.evidence;
  await persistLiveEvidence();
  evidence.imageIdentity = (await dockerCommand(['image', 'inspect', image!, '--format', '{{.Id}}'])).trim();
  if (expectedImageId) assert.equal(evidence.imageIdentity, expectedImageId,
    'The combined soak must retain the previously qualified executor image');
  await startProcess(false);
  await startProcess(true);
  request = await createAcceptanceBrowserSession(base, { email: configured.environment.INITIAL_OWNER_EMAIL,
    password: configured.environment.INITIAL_OWNER_PASSWORD }, { onRefresh: () => {
      evidence.ownerRefreshes = Number(evidence.ownerRefreshes ?? 0) + 1;
    } });
  const conversation = await request<{ id: string }>('/conversations', { title: 'Autonomous long-running stream verification', model: configured.modelRoute });
  await api!.seedHistory(conversation.id);
  const run = await request<RunState>('/runs', {
    conversationId: conversation.id, model: configured.modelRoute, providerStreamingEnabled: true,
    tools: [{ name: 'workspace' }, { name: 'autonomous-approval' }],
    settings: { maxTokens: 4096, reasoningEffort: 'high' },
    execution: { durable: true, maxToolCallRounds: 100, maxDurationMs: settings.deadlineMs, context: configured.context },
    content: [{ type: 'text', text: `Start one durable workspace; the harness seeds the existing ledger CLI project immediately after creation.
Complete my corrected earlier task, repair tests and implement JSON export. Preserve fixtures/original-data.json and .setup-complete.json exactly.
The harness also supplies protected ${SOAK_DRIVER_PATH}; do not modify it. After fixing and testing summary.ts, start exactly one
async workspace_exec command: node ${SOAK_DRIVER_PATH}. It continuously validates fresh ledger cases for ${durationMs}ms.
Keep responsibility for this async command until it finishes. Do not restart it, finish compute, publish externally or rerun setup.
Monitor ${SOAK_PROGRESS_PATH} and command status. The harness paces model requests about ${settings.modelPacingMs / 1000} seconds apart while the stream runs.
Use short synchronous commands such as sleep 2; cat ${SOAK_PROGRESS_PATH}; do not sleep more than 2 seconds in a tool call.
After the stream finishes, verify its command result and rerun public tests. Request confirm_verification with reportPath ${SOAK_RESULT_PATH}.
${autonomousCompletionInstructions(SOAK_RESULT_PATH)}` }],
  });
  assert(run.runId);
  runId = run.runId;
  evidence.runId = runId;
  await monitorRun();
}

async function monitorRun(): Promise<void> {
  assert(runId);
  const deadline = Date.now() + settings.deadlineMs;
  while (Date.now() < deadline) {
    assertAutonomousTransportSucceeded(processes);
    const state = await request<RunState>(`/runs/${runId}`);
    assertAutonomousTransportSucceeded(processes);
    workspace = await findWorkspace() ?? workspace;
    assert(!['failed', 'cancelled'].includes(state.status ?? ''), `Run stopped: ${state.errorMessage ?? state.status}`);
    assert.notEqual(state.statusDetail, 'waiting_for_recovery', 'Safe-boundary restarts must not create uncertain synchronous commands');
    if (state.status === 'completed') {
      await verifyCompletedRun();
      return;
    }
    // After approval only artifact publication and the final answer remain. The
    // engine may stop compute concurrently, so use retained files for final checks.
    const progress = seeded && !approved ? await observeProgress() : undefined;
    await handleBoundary(progress);
    await approveFinalVerification(state);
    await persistLiveEvidence();
    await delay(smoke ? 500 : 10_000);
  }
  throw new Error('The bounded autonomous soak deadline expired');
}

async function verifyCompletedRun(): Promise<void> {
  assert(approved && workerRestarted && apiRestarted && executorReplaced && workspace?.storageId && runId);
  assert.deepEqual(processes.flatMap(child => child.observations).filter(item => item.kind === 'approved-operation')
    .map(item => item.arguments), [{ reportPath: SOAK_RESULT_PATH }]);
  await verifyWorkloadReceipt();
  evidence.execution = await request<RunState>(`/runs/${runId}/execution`);
  evidence.result = await verifyAutonomousResult(request, runId, workspace, image!, SOAK_RESULT_PATH, base);
}

async function stopCompute(deleteFiles: boolean): Promise<void> {
  if (typeof request !== 'function') return;
  const inventory = await listOwnedWorkspaces();
  const runs = new Set([runId, ...inventory.map(item => item.parentRunId)].filter((id): id is string => Boolean(id)));
  for (const id of runs) {
    const state = await request<RunState>(`/runs/${id}`);
    if (!['completed', 'failed', 'cancelled'].includes(state.status ?? '')) await request(`/runs/${id}/cancel`, {});
  }
  for (const item of inventory) {
    if (item.status === 'deleted') continue;
    await waitFor(() => request<WorkspaceRun>(`/workspaces/runs/${item.id}`),
      value => value.status === 'retained' && !value.runnerId, 'terminal soak compute cleanup');
    if (deleteFiles) await request(`/workspaces/runs/${item.id}`, undefined, 'DELETE');
  }
}

function verifyCombinedRequirements(): void {
  if (evidence.passed === true) assertAutonomousTransportSucceeded(processes);
  const renewals = processes.flatMap(item => item.observations).filter(item => item.kind === 'workspace-credentials-renewed'
    && item.workspaceId === workspace?.id && item.generation === evidence.initialGeneration);
  evidence.renewals = renewals;
  if (!smoke && evidence.passed === true) {
    const observedRenewals = spacedCredentialRenewals(renewals.map(item => Date.parse(item.observedAt ?? '')));
    evidence.spacedCredentialRenewals = observedRenewals;
    assert(observedRenewals >= settings.minimumRenewals,
      `Expected at least ${settings.minimumRenewals} actual one-hour workspace credential renewals`);
    const execution = evidence.execution as RunState;
    assert(execution.compactions && execution.compactions >= 1, 'No persisted model compaction during the combined workload');
  }
}

async function preserveDatabase(): Promise<void> {
  if (!infrastructure) return;
  const { postgresContainerId, database } = infrastructure.evidence;
  const snapshot = await dockerCommand(['exec', postgresContainerId, 'pg_dump', '--username', 'gaia_acceptance',
    '--dbname', database, '--no-owner', '--no-acl']);
  const path = join(directory, 'failed-authority.sql');
  await writeFile(path, snapshot);
  evidence.databaseSnapshot = { path, sha256: createHash('sha256').update(snapshot).digest('hex') };
}

async function finalize(): Promise<void> {
  const failures: unknown[] = [];
  await attemptCleanup(failures, verifyCombinedRequirements);
  let mayRemoveInfrastructure = await preserveFailedAuthority(failures);
  if (!await attemptCleanup(failures, () => stopCompute(evidence.passed === true))) mayRemoveInfrastructure = false;
  if (typeof request === 'function') await attemptCleanup(failures, () => request('/auth/logout', {}, 'POST'));
  for (const child of [...processes].reverse()) {
    await attemptCleanup(failures, () => child.stop());
  }
  await attemptCleanup(failures, async () => {
    evidence.paidBudget = JSON.parse(await readFile(join(directory, 'model-budget.json'), 'utf8'));
  });
  if (!await preserveFailedAuthority(failures)) mayRemoveInfrastructure = false;
  let infrastructureCleanup = infrastructure ? 'retained' : 'not-created';
  if (infrastructure && mayRemoveInfrastructure) {
    infrastructureCleanup = await attemptCleanup(failures, () => infrastructure!.stop()) ? 'removed' : 'incomplete';
  }
  await writeFinalEvidence(failures, infrastructureCleanup);
  if (evidence.passed === true) await rm(directory, { recursive: true, force: true });
  if (evidence.passed !== true) throw new Error('Autonomous soak failed; private evidence is retained');
}

async function attemptCleanup(failures: unknown[], operation: () => unknown | Promise<unknown>): Promise<boolean> {
  try {
    await operation();
    return true;
  } catch (error) {
    evidence.passed = false;
    failures.push(error);
    return false;
  }
}

async function preserveFailedAuthority(failures: unknown[]): Promise<boolean> {
  if (evidence.passed === true || evidence.databaseSnapshot) return true;
  return attemptCleanup(failures, preserveDatabase);
}

async function writeFinalEvidence(failures: unknown[], infrastructureCleanup: string): Promise<void> {
  evidence.processes = processes.map(child => ({ termination: child.termination, observations: child.observations }));
  evidence.cleanup = { passed: failures.length === 0, infrastructure: infrastructureCleanup };
  if (failures.length) evidence.cleanupFailures = failures.map(error => error instanceof Error ? error.message : 'Unknown cleanup error');
  if (evidence.passed !== true) evidence.retainedDirectory = directory;
  const output = join(root, 'out/validation');
  await mkdir(output, { recursive: true });
  await writeFile(join(output, `autonomous-soak-${runId ?? Date.now()}.json`), JSON.stringify(evidence, null, 2));
  await persistLiveEvidence();
}

try {
  await runScenario();
  // Drain wire/usage evidence while files and authority still exist. A successful SDK
  // retry cannot postpone an unknown earlier HTTP outcome until after owner DELETE.
  await worker!.drainPaidBudget();
  await api!.drainPaidBudget();
  assertAutonomousTransportSucceeded(processes);
  assert.equal((await dockerCommand(['image', 'inspect', image!, '--format', '{{.Id}}'])).trim(), evidence.imageIdentity,
    'The selected image alias must remain unchanged throughout qualification');
  evidence.passed = true;
  evidence.finishedAt = new Date().toISOString();
} catch (error) {
  evidence.passed = false;
  evidence.failure = error instanceof Error ? error.message : 'Unknown autonomous soak error';
} finally {
  await finalize();
}
