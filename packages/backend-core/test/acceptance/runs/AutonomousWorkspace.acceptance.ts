import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import type { WorkspaceRun } from '../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import type { RunContextSettings } from '../../../src/core/domain/ports/ai/llm/RunContextAdapter.js';
import { configureAutonomousEnvironment } from './AutonomousRunEnvironment.ts';
import { AutonomousBackendProcess } from './AutonomousBackendProcess.ts';
import { dockerCommand, seedAutonomousProject, verifyAutonomousProject } from './AutonomousWorkspaceDocker.ts';
import { AUTONOMOUS_TASK_CONTINUATION_PROMPT } from './AutonomousWorkspaceTask.ts';
import { verifyModelCommandCancellation, verifyUncertainModelCommand } from './AutonomousWorkspaceFaults.ts';
import { autonomousCompletionInstructions, verifyAutonomousResult } from './AutonomousWorkspaceResults.ts';
import { createAcceptanceBrowserSession } from '../support/AcceptanceBrowserSession.ts';
import type { AutonomousContextProfile } from './AutonomousContextProfiles.ts';
import { autonomousProviderPolicy } from './AutonomousProviderPolicy.ts';
import { createWorkspaceArtifactStorage, type WorkspaceArtifactStorage } from '../workspaces/support/workspaceArtifactStorage.ts';

interface RunView {
  id?: string;
  runId?: string;
  status?: string;
  statusDetail?: string;
  errorMessage?: string;
  compactions?: number;
  consumedToolRounds?: number;
  uncertainToolCallIds?: string[];
  pendingApproval?: { approvalRequestId: string; calls?: unknown[] };
}

assert.equal(process.env.GAIA_AUTONOMOUS_RUN_ACCEPTANCE, 'true', 'Explicit paid autonomous acceptance opt-in is required');
const image = process.env.WORKSPACE_EXECUTOR_TEST_IMAGE;
assert(image, 'Select an unchanged candidate executor image');
const providerPolicy = autonomousProviderPolicy(process.env.GAIA_AUTONOMOUS_PROVIDER);
const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const directory = await mkdtemp(join(tmpdir(), 'gaia-autonomous-'));
const evidence: Record<string, unknown> = { startedAt: new Date().toISOString(), model: providerPolicy.modelRoute, image };
const ownedRuns = new Set<string>();
const ownedWorkspaces = new Set<string>();
const processes: AutonomousBackendProcess[] = [];
let backend: AutonomousBackendProcess | undefined;
let modelRoute: string;
let contextSettings: RunContextSettings;
let contextProfile: AutonomousContextProfile;
let archivePages = 0;
let request: <T>(route: string, body?: unknown, method?: string) => Promise<T>;
let artifactStorage: WorkspaceArtifactStorage | undefined;

async function waitUntil<T>(read: () => Promise<T>, accepted: (value: T) => boolean, label: string, timeoutMs = 120_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (accepted(value)) return value;
    await delay(250);
  }
  throw new Error(`Timed out: ${label}`);
}

async function startBackend(barriers: number[]): Promise<AutonomousBackendProcess> {
  const candidate = new AutonomousBackendProcess(barriers, { startupTimeoutMs: 300_000 });
  processes.push(candidate);
  await candidate.ready();
  backend = candidate;
  return candidate;
}

async function workspaces(): Promise<WorkspaceRun[]> {
  const workspaces: WorkspaceRun[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;

  do {
    const query = cursor ? `?limit=100&cursor=${encodeURIComponent(cursor)}` : '?limit=100';
    const result = await request<{ workspaces: WorkspaceRun[]; nextCursor?: string }>(`/workspaces/runs${query}`);
    for (const workspace of result.workspaces) ownedWorkspaces.add(workspace.id);
    workspaces.push(...result.workspaces);
    cursor = result.nextCursor;
    if (cursor) {
      assert(!cursors.has(cursor), 'Workspace listing must advance its cursor');
      cursors.add(cursor);
    }
  } while (cursor);

  return workspaces;
}

async function workspaceFor(runId: string): Promise<WorkspaceRun | undefined> {
  return (await workspaces()).find(item => item.parentRunId === runId);
}

async function startRun(conversationId: string, text: string, workspaceId?: string): Promise<string> {
  const context = workspaceId ? contextProfile.continuationContext : contextSettings;
  if (workspaceId) evidence.continuationContext = context;
  const started = await request<RunView>('/runs', {
    conversationId, model: modelRoute, providerStreamingEnabled: true,
    content: [{ type: 'text', text }], tools: [{ name: 'workspace' }, { name: 'autonomous-approval' }],
    settings: { maxTokens: contextProfile.reservedOutputTokens, reasoningEffort: providerPolicy.reasoningEffort },
    ...(workspaceId ? { workspaceIds: [workspaceId] } : {}),
    execution: {
      durable: true, maxToolCallRounds: 80, maxDurationMs: 2_700_000,
      context,
    },
  });
  assert(started.runId);
  ownedRuns.add(started.runId);
  return started.runId;
}

interface AutonomousTaskProgress {
  readonly runId: string;
  readonly injectFaults: boolean;
  readonly previousApprovals: number;
  readonly handled: Set<string>;
  readonly deadline: number;
  seeded: boolean;
  restarted: boolean;
  replaced: boolean;
  approved: boolean;
}

async function completeAutonomousTask(
  progress: AutonomousTaskProgress,
  workspace: WorkspaceRun | undefined,
  activeBackend: AutonomousBackendProcess,
): Promise<WorkspaceRun> {
  const { runId, injectFaults } = progress;
  assert(workspace && progress.approved, 'Completion requires the owner approval receipt');
  if (injectFaults) {
    assert(progress.seeded && progress.restarted && progress.replaced, 'Every requested recovery fault must actually execute');
  }

  const execution = await request<RunView>(`/runs/${runId}/execution`);
  if (injectFaults && contextProfile.minimumCodingCompactions > 0) {
    assert((execution.compactions ?? 0) >= contextProfile.minimumCodingCompactions,
      'The autonomous stress task must cross at least three real compactions');
  }
  if (archivePages > 0) {
    assert((execution.compactions ?? 0) > 0, 'An archived-history coding Run must actually compact before qualification');
  }
  evidence[injectFaults ? 'codingExecution' : 'laterExecution'] = execution;
  if (injectFaults) {
    const target = contextProfile.targetCodingCompactions ?? contextProfile.minimumCodingCompactions;
    evidence.codingCompactionGoal = { actual: execution.compactions ?? 0, target,
      met: (execution.compactions ?? 0) >= target };
  }
  evidence[injectFaults ? 'codingResult' : 'laterResult'] = await verifyAutonomousResult(request, runId,
    workspace, image!, injectFaults ? 'reports/results.json' : 'reports/notebook.json', process.env.API_BASE_URL!,
    artifactStorage, injectFaults ? 1 : 2);

  const operations = activeBackend.observations.filter(item => item.kind === 'approved-operation');
  const operation = operations.at(-1);
  assert.equal(operations.length,
    injectFaults ? 1 : progress.previousApprovals + 1);
  assert.deepEqual(operation?.arguments, { reportPath: injectFaults ? 'reports/results.json' : 'reports/notebook.json' });
  return workspace;
}

async function restartAutonomousBackend(progress: AutonomousTaskProgress, activeBackend: AutonomousBackendProcess): Promise<void> {
  const before = await request<RunView>(`/runs/${progress.runId}/execution`);
  await activeBackend.stop(true);
  await startBackend(Array.from({ length: 60 }, (_, index) => index + 2));
  const after = await request<RunView>(`/runs/${progress.runId}/execution`);
  assert((after.consumedToolRounds ?? 0) >= (before.consumedToolRounds ?? 0));

  progress.restarted = true;
  evidence.backendRestart = { before, after };
  console.log('Restarted actual backend at a recorded model-request boundary');
}

async function replaceAutonomousExecutor(
  progress: AutonomousTaskProgress,
  workspace: WorkspaceRun,
  runnerId: string,
  activeBackend: AutonomousBackendProcess,
): Promise<void> {
  const generation = workspace.generation ?? 0;
  await dockerCommand(['rm', '-f', runnerId]);
  await activeBackend.reconcile();
  const restored = await waitUntil(() => request<WorkspaceRun>(`/workspaces/runs/${workspace.id}`),
    item => item.status === 'running' && (item.generation ?? 0) > generation, 'executor replacement');
  assert.equal(restored.storageId, workspace.storageId);

  progress.replaced = true;
  evidence.executorReplacement = { previousGeneration: generation, generation: restored.generation, storageId: restored.storageId };
  console.log('Replaced the executor while retaining its workspace volume');
}

/** A backend restart skips the old boundary release and immediately polls its replacement. */
async function handleAutonomousBoundary(
  progress: AutonomousTaskProgress,
  workspace: WorkspaceRun | undefined,
  activeBackend: AutonomousBackendProcess,
): Promise<boolean> {
  const processIndex = processes.indexOf(activeBackend);
  const boundary = activeBackend.observations.find(item => item.kind === 'model-boundary'
    && !progress.handled.has(`${processIndex}:${item.ordinal}`));
  if (!boundary) return false;

  assert(boundary.ordinal);
  progress.handled.add(`${processIndex}:${boundary.ordinal}`);
  if (!progress.seeded && workspace?.runnerId) {
    await seedAutonomousProject(workspace.runnerId);
    progress.seeded = true;
    console.log('Seeded disposable coding project after normal workspace creation');
  } else if (progress.injectFaults && progress.seeded && !progress.restarted && boundary.ordinal >= 3) {
    await restartAutonomousBackend(progress, activeBackend);
    return true;
  } else if (progress.injectFaults && progress.restarted && !progress.replaced && workspace?.runnerId) {
    await replaceAutonomousExecutor(progress, workspace, workspace.runnerId, activeBackend);
  }

  activeBackend.release(boundary.ordinal);
  return false;
}

async function approveAutonomousTask(
  progress: AutonomousTaskProgress,
  run: RunView,
  workspace: WorkspaceRun | undefined,
  activeBackend: AutonomousBackendProcess,
): Promise<void> {
  if (run.statusDetail !== 'waiting_for_approval' || progress.approved) return;

  assert(workspace?.storageId);
  const recovery = await request<RunView>(`/runs/${progress.runId}/recovery`);
  assert(recovery.pendingApproval?.approvalRequestId);
  assert.equal(activeBackend.observations.filter(item => item.kind === 'approved-operation').length,
    progress.injectFaults ? 0 : progress.previousApprovals);
  const verification = await verifyAutonomousProject(workspace.storageId, image!, progress.injectFaults ? 1 : 2);
  evidence[progress.injectFaults ? 'initialIndependentVerification' : 'laterIndependentVerification'] = verification;
  if (!progress.injectFaults) {
    assert.notDeepEqual(publicTestManifest(verification), publicTestManifest(evidence.initialIndependentVerification),
      'The continuation feature requires added or changed public tests');
  }

  const unchanged = JSON.stringify(recovery.pendingApproval);
  await delay(1000);
  assert.equal(JSON.stringify((await request<RunView>(`/runs/${progress.runId}/recovery`)).pendingApproval), unchanged);
  await request(`/runs/${progress.runId}/approvals/${recovery.pendingApproval.approvalRequestId}/approve`, {});
  progress.approved = true;
}

function publicTestManifest(verification: unknown): Record<string, string> {
  assert(verification && typeof verification === 'object' && 'testManifest' in verification);
  const manifest = verification.testManifest;
  assert(manifest && typeof manifest === 'object' && !Array.isArray(manifest));
  assert(Object.values(manifest).every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)));
  return manifest as Record<string, string>;
}

async function finishAutonomousTask(runId: string, injectFaults: boolean): Promise<WorkspaceRun> {
  const progress: AutonomousTaskProgress = {
    runId, injectFaults, seeded: !injectFaults, restarted: false, replaced: false, approved: false,
    previousApprovals: backend?.observations.filter(item => item.kind === 'approved-operation').length ?? 0,
    handled: new Set<string>(), deadline: Date.now() + 2_700_000,
  };

  while (Date.now() < progress.deadline) {
    assert(backend);
    const activeBackend = backend;
    const run = await request<RunView>(`/runs/${runId}`);
    assert(!['failed', 'cancelled'].includes(run.status ?? '') && run.statusDetail !== 'waiting_for_recovery', JSON.stringify(run));
    const workspace = await workspaceFor(runId);
    if (workspace) ownedWorkspaces.add(workspace.id);
    if (run.status === 'completed') return completeAutonomousTask(progress, workspace, activeBackend);

    if (await handleAutonomousBoundary(progress, workspace, activeBackend)) continue;
    await approveAutonomousTask(progress, run, workspace, activeBackend);
    await delay(250);
  }
  throw new Error('Autonomous task exceeded its explicit 45-minute deadline');
}

async function inventoryOwnedWorkspaces(failures: unknown[]): Promise<WorkspaceRun[]> {
  let inventory: WorkspaceRun[] = [];
  try {
    inventory = await workspaces();
    for (const workspace of inventory) ownedWorkspaces.add(workspace.id);
  } catch (error) {
    failures.push(error);
  }
  return inventory;
}

async function cancelOwnedRuns(failures: unknown[]): Promise<void> {
  for (const id of ownedRuns) {
    try {
      const run = await request<RunView>(`/runs/${id}`);
      if (!['completed', 'failed', 'cancelled'].includes(run.status ?? '')) await request(`/runs/${id}/cancel`, {});
    } catch (error) {
      failures.push(error);
    }
  }
}

async function deleteOwnedWorkspaces(failures: unknown[]): Promise<void> {
  for (const id of ownedWorkspaces) {
    try {
      await waitUntil(() => request<WorkspaceRun>(`/workspaces/runs/${id}`),
        item => item.status === 'retained' && !item.runnerId || item.status === 'deleted', 'terminal workspace cleanup', 30_000);
      await request(`/workspaces/runs/${id}`, undefined, 'DELETE');
    } catch (error) {
      failures.push(error);
    }
  }
}

async function stopOwnedBackends(failures: unknown[]): Promise<void> {
  const stopped = await Promise.allSettled(processes.map(process => process.stop()));
  for (const result of stopped) if (result.status === 'rejected') failures.push(result.reason);
}

async function recordPaidBudget(failures: unknown[]): Promise<void> {
  try {
    const budget = JSON.parse(await readFile(join(directory, 'model-budget.json'), 'utf8')) as Record<string, unknown>;
    evidence.paidBudget = { ...budget,
      usageTotalsComplete: typeof budget.unaccountedRequests === 'number' && budget.unaccountedRequests === 0,
      processTerminations: processes.map(process => process.termination ?? { unexpectedExit: true }),
    };
  } catch (error) {
    if (processes.length > 0 || (error as NodeJS.ErrnoException).code !== 'ENOENT') failures.push(error);
  }
}

function cleanupInventory(inventory: WorkspaceRun[], failures: unknown[]) {
  return {
    passed: failures.length === 0,
    runs: [...ownedRuns], workspaces: [...ownedWorkspaces],
    resources: inventory.map(workspace => ({
      id: workspace.id, status: workspace.status, runnerProvider: workspace.runnerProvider,
      runnerId: workspace.runnerId, storageId: workspace.storageId, stateStorageId: workspace.stateStorageId,
    })),
    ...(failures.length ? { retainedDirectory: directory,
      failures: failures.map(error => error instanceof Error ? error.message : String(error)) } : {}),
  };
}

async function cleanup(): Promise<void> {
  const failures: unknown[] = [];
  let inventory: WorkspaceRun[] = [];
  if (typeof request === 'function') {
    inventory = await inventoryOwnedWorkspaces(failures);
    await cancelOwnedRuns(failures);
    await deleteOwnedWorkspaces(failures);
    try {
      await request('/auth/logout', {}, 'POST');
    } catch (error) {
      failures.push(error);
    }
  }

  await stopOwnedBackends(failures);
  await recordPaidBudget(failures);
  try {
    await artifactStorage?.cleanup();
  } catch (error) {
    failures.push(error);
  }
  evidence.cleanup = cleanupInventory(inventory, failures);
  if (failures.length) {
    await writeFile(join(directory, 'cleanup-inventory.json'), JSON.stringify(evidence.cleanup, null, 2));
    throw new AggregateError(failures, `Autonomous cleanup failed; isolated recovery metadata retained at ${directory}`);
  }
  await rm(directory, { recursive: true, force: true });
}

async function preserveFailureDatabase(failures: unknown[]): Promise<void> {
  if (evidence.passed !== false || ownedRuns.size === 0) return;

  try {
    const output = join(root, 'out/validation');
    await mkdir(output, { recursive: true });
    const { DatabaseSync, backup } = await import('node:sqlite');
    const database = new DatabaseSync(join(directory, 'candidate.sqlite'), { readOnly: true });
    const target = join(output, `autonomous-failed-${[...ownedRuns][0]}.sqlite`);
    try {
      await backup(database, target);
      evidence.failureDatabase = target;
    } finally {
      database.close();
    }
  } catch (error) {
    failures.push(error);
  }
}

async function finalizeCleanup(failures: unknown[]): Promise<void> {
  try {
    await cleanup();
  } catch (error) {
    evidence.passed = false;
    evidence.cleanupFailure = error instanceof Error ? error.message : String(error);
    failures.push(error);
  }
}

async function persistAcceptanceEvidence(failures: unknown[]): Promise<void> {
  try {
    const output = join(root, 'out/validation');
    await mkdir(output, { recursive: true });
    const serialized = JSON.stringify(evidence, null, 2);
    const attemptId = typeof evidence.runId === 'string' ? evidence.runId : String(evidence.startedAt).replaceAll(':', '-');
    await writeFile(join(output, `autonomous-workspace-${attemptId}.json`), serialized);
    await writeFile(join(output, 'autonomous-workspace-result.json'), serialized);
  } catch (error) {
    failures.push(error);
  }
}

async function finalizeAcceptance(): Promise<void> {
  const failures: unknown[] = [];
  await preserveFailureDatabase(failures);
  await finalizeCleanup(failures);
  await persistAcceptanceEvidence(failures);
  if (failures.length) throw new AggregateError(failures, 'Autonomous acceptance finalization failed');
}

try {
  artifactStorage = createWorkspaceArtifactStorage(directory, randomBytes(24).toString('hex'),
    process.env.GAIA_AUTONOMOUS_ARTIFACT_STORAGE ?? 'filesystem');
  await artifactStorage.prepare();
  evidence.artifactStorage = { provider: artifactStorage.provider, ownsContainer: artifactStorage.provider !== 'filesystem' };
  const configuration = await configureAutonomousEnvironment(root, directory, image, artifactStorage);
  const { base, environment } = configuration;
  modelRoute = configuration.modelRoute;
  contextSettings = configuration.context;
  contextProfile = configuration.profile;
  archivePages = configuration.archivePages;
  evidence.model = modelRoute;
  evidence.context = contextSettings;
  evidence.contextProfile = contextProfile;
  evidence.archivePages = archivePages;
  evidence.imageIdentity = (await dockerCommand(['image', 'inspect', image, '--format', '{{.Id}}'])).trim();
  await startBackend(Array.from({ length: 60 }, (_, index) => index + 2));
  request = await createAcceptanceBrowserSession(base, {
    email: environment.INITIAL_OWNER_EMAIL, password: environment.INITIAL_OWNER_PASSWORD,
  }, { onRefresh: () => {
    evidence.ownerSessionRefreshes = Number(evidence.ownerSessionRefreshes ?? 0) + 1;
  } });
  const conversation = await request<{ id: string }>('/conversations', { title: 'Autonomous workspace qualification', model: modelRoute });
  await backend!.seedHistory(conversation.id);
  const runId = await startRun(conversation.id,
    `Start one durable workspace. The qualification harness supplies the existing ledger-report project immediately after workspace creation. Then independently complete my corrected task from the earlier messages. Do not finish workspace compute yourself. When all tests and the corrected report are ready, call confirm_verification with reportPath reports/results.json and wait for owner approval. ${autonomousCompletionInstructions('reports/results.json')}`);
  evidence.runId = runId;
  const workspace = await finishAutonomousTask(runId, true);
  assert(workspace.storageId);
  evidence.retainedIndependentVerification = await verifyAutonomousProject(workspace.storageId, image, 1);
  if (artifactStorage.provider !== 'filesystem') {
    await backend!.stop(true);
    await startBackend(Array.from({ length: 60 }, (_, index) => index + 2));
    evidence.artifactAfterRestart = await verifyAutonomousResult(request, runId, workspace, image,
      'reports/results.json', base, artifactStorage);
    assert.deepEqual(evidence.artifactAfterRestart, evidence.codingResult,
      'Restart must preserve the original report, invocation records and stored artifact bytes');
  }
  const laterRun = await startRun(conversation.id,
    `${AUTONOMOUS_TASK_CONTINUATION_PROMPT}\nUse the attached workspace ${workspace.id}; do not create another. Do not finish its compute yourself. Call confirm_verification with reportPath reports/notebook.json when verified, wait for approval. ${autonomousCompletionInstructions('reports/notebook.json')}`, workspace.id);
  evidence.laterRunId = laterRun;
  await finishAutonomousTask(laterRun, false);
  const faults = { request, startRun, backend: backend!, conversationId: conversation.id, workspaceId: workspace.id, image };
  evidence.uncertainCommand = await verifyUncertainModelCommand(faults);
  evidence.cancellation = await verifyModelCommandCancellation(faults);
  evidence.completedAt = new Date().toISOString();
  evidence.passed = true;
  console.log(JSON.stringify(evidence));
} catch (error) {
  evidence.passed = false;
  evidence.failure = error instanceof Error ? error.message : 'Unknown acceptance failure';
  console.error('Autonomous acceptance failed:', evidence.failure);
  throw error;
} finally {
  await finalizeAcceptance();
}
