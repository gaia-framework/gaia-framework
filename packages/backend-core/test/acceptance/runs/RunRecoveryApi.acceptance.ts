import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import { createAcceptanceAuthEnvironment } from '../approvals/support/acceptanceAuthEnvironment.ts';
import { clearDockerAcceptanceEnvironment } from '../support/dockerAcceptanceEnvironment.ts';
import { calls, resultReferences, workspaceResults } from './RunRecoveryFixture.ts';
import type { WorkspaceRun } from '../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import { completedBoundaries, startBackendProcess } from './RunRecoveryBackendProcess.ts';
import { startAcceptanceRedis } from './AcceptanceRedis.ts';
import { createFaultProxy, startFullRunFaultInfrastructure } from './FullRunFaultInfrastructure.ts';
import { startProviderFaultServer } from './FullRunProviderFaultServer.ts';

interface ApiRecord {
  id?: string;
  runId?: string;
  status?: string;
  statusDetail?: string;
  errorCode?: string;
  consumedToolRounds?: number;
  compactions?: number;
  pendingApproval?: { approvalRequestId: string };
}

assert.equal(process.env.GAIA_RUN_DURABLE_API_ACCEPTANCE, 'true', 'Explicit API acceptance opt-in is required');
const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const directory = await mkdtemp(join(tmpdir(), 'gaia-durable-api-'));
const bullmq = process.env.GAIA_RUN_DURABLE_API_QUEUE === 'bullmq';
const workspaceDocker = process.env.GAIA_RUN_DURABLE_API_WORKSPACE_DOCKER === 'true';
const workspaceImage = process.env.WORKSPACE_EXECUTOR_TEST_IMAGE;
const realProvider = process.env.GAIA_RUN_DURABLE_API_REAL_PROVIDER;
const fullRunFaults = process.env.GAIA_RUN_FULL_RUN_FAULT_ACCEPTANCE === 'true';
const preserveEvidence = process.env.GAIA_RUN_DURABLE_API_PRESERVE_EVIDENCE === 'true';
let faultInfrastructure: Awaited<ReturnType<typeof startFullRunFaultInfrastructure>> | undefined;
let executorProxy: Awaited<ReturnType<typeof createFaultProxy>> | undefined;
let providerFaultServer: Awaited<ReturnType<typeof startProviderFaultServer>> | undefined;
if (fullRunFaults) assert(bullmq && workspaceDocker && !realProvider, 'Fault tests require isolated queue/Docker and no vendor requests');
if (fullRunFaults) console.log(JSON.stringify({ phase: 'full-run-fault-start', directory, pid: process.pid, startedAt: new Date().toISOString() }));
const realProviderCredentials = Object.fromEntries(['OPENAI_API_KEY', 'GOOGLE_AI_API_KEY', 'ANTHROPIC_API_KEY']
  .flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []));
const realProviderModel = realProvider ? process.env[`GAIA_CONTEXT_${realProvider.toUpperCase()}_MODEL`] : undefined;
if (realProvider) {
  assert(['openai', 'google', 'anthropic'].includes(realProvider), 'Select openai, google or anthropic for real retention acceptance');
  assert(!bullmq && !workspaceDocker, 'Real retention acceptance uses an isolated standalone backend');
  const key = { openai: 'OPENAI_API_KEY', google: 'GOOGLE_AI_API_KEY', anthropic: 'ANTHROPIC_API_KEY' }[realProvider]!;
  assert(realProviderCredentials[key], `Set ${key} for explicitly opted-in paid acceptance`);
  assert(process.env[`GAIA_CONTEXT_${realProvider.toUpperCase()}_MODEL`], 'Select an explicit real retention model');
}
if (workspaceDocker) {
  assert(workspaceImage, 'Set WORKSPACE_EXECUTOR_TEST_IMAGE to the candidate Docker image');
}
let stopBackend = () => Promise.resolve();
let stopWorker = () => Promise.resolve();
let stopRedis = () => Promise.resolve();
let cleanupWorkspaces = () => Promise.resolve();
const acceptanceErrors: unknown[] = [];

async function chooseBackendPort(): Promise<number> {
  const { createServer } = await import('node:net');
  for (let attempt = 0; attempt < 20; attempt++) {
    const reservation = createServer();
    try {
      // Keep the restart callback outside the default client ephemeral port ranges.
      await new Promise<void>((done, reject) => {
        reservation.once('error', reject);
        reservation.listen(randomInt(20_000, 30_000), '127.0.0.1', done);
      });
      const port = (reservation.address() as AddressInfo).port;
      await new Promise<void>(done => reservation.close(() => done()));
      return port;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    }
  }
  throw new Error('No isolated backend test port is available');
}

async function removeOwnedDockerWorkspaces(): Promise<void> {
  if (!workspaceDocker) return;

  const { default: Docker } = await import('dockerode');
  const { stopLocalRunner } = await import('../../../src/modules/workspaces/infrastructure/providers/docker/LocalDockerPair.js');
  const docker = new Docker();
  const workspaceIds = [...workspaceResults.values()].flatMap(results => results
    .filter(result => result.toolName === 'workspace_run_start')
    .map(result => (result.output as { runId: string }).runId));
  for (const id of workspaceIds) {
    assert(/^[a-f0-9-]{36}$/.test(id), 'Only a task-owned workspace UUID may be cleaned up');
    const containers = await docker.listContainers({ all: true });
    const pairs = new Set(containers.map(container => container.Labels?.['org.gaia.workspace.pair']));
    for (const name of pairs) {
      if (name && new RegExp(`^gaia-workspace-${id}-[0-9]+$`).test(name)) await stopLocalRunner(docker, name);
    }
    for (const name of [`gaia-workspace-${id}`, `gaia-workspace-private-${id}`]) {
      try {
        await docker.getVolume(name).remove();
      } catch (error) {
        if ((error as { statusCode?: number }).statusCode !== 404) throw error;
      }
    }
  }
}

try {
  const template = await readFile(join(root, 'apps/backend/config.yaml'), 'utf8');
  const nonce = randomBytes(24).toString('hex');

  // This check owns its environment, database, auth keys and blob store.
  clearDockerAcceptanceEnvironment(process.env);
  for (const match of template.matchAll(/\$\{([A-Z0-9_]+)(?::-.*?)?\}/g)) {
    if (match[1].endsWith('_ENABLED')) process.env[match[1]] = 'false';
    if (match[1].endsWith('_API_KEY') && !match[1].endsWith('_ALLOW_API_KEY')) {
      process.env[match[1]] = 'fixture-unused';
    }
  }

  const env: Record<string, string> = {
    HOST: '0.0.0.0', PORT: '0', USE_HTTPS: 'false',
    NODE_ENV: 'development', GAIA_ENV: 'development', GAIA_FRAMEWORK_CONFIG_DIR: directory,
    GAIA_DEPLOYMENT_MODE: 'standalone', GAIA_PROCESS_ROLE: 'combined',
    DATABASE_TYPE: 'sqlite', SQLITE_FILENAME: join(directory, 'candidate.sqlite'),
    DATABASE_MIGRATIONS_MODE: 'auto', REDIS_ENABLED: 'false', QUEUE_PROVIDER: 'memory',
    GAIA_CONFIG_queues_registry_runs_leaseDurationMs: '3000',
    GAIA_CONFIG_queues_registry_runs_recovery_intervalMs: '1000',
    GAIA_ROUTING_PROVIDER: 'local', GAIA_RATE_LIMIT_PROVIDER: 'memory',
    INITIAL_OWNER_EMAIL: `durable-${nonce}@example.test`, INITIAL_OWNER_PASSWORD: `Fixture-${nonce}!`,
    GAIA_AUTH_EMAIL_ENABLED: 'true', GAIA_ACCESS_MODE: 'restricted',
    PASSWORD_RESET_TOKEN_HMAC_KEY: nonce, EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: nonce,
    IDENTITY_LINK_TOKEN_HMAC_KEY: nonce,
    TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    BLOB_STORAGE_ENABLED: 'true', BLOB_STORAGE_PROVIDER: 'filesystem',
    BLOB_STORAGE_FILESYSTEM_ROOT: join(directory, 'blobs'), BLOB_STORAGE_DELIVERY_SIGNING_KEY: nonce,
    ENABLE_KNOWLEDGE_GRAPH: 'false', OTEL_ENABLED: 'false', OTEL_SDK_DISABLED: 'true', LOG_LEVEL: 'error',
    OPENAI_API_KEY: 'fixture-unused', OPENAI_LLM_PROVIDER_ENABLED: 'true',
    DEFAULT_MODEL: 'durable-fixture/actions',
    AZURE_SPEECH_KEY: 'fixture-unused', AZURE_SPEECH_REGION: 'eastus',
    AWS_DEFAULT_REGION: 'us-east-1', AWS_EC2_METADATA_DISABLED: 'true',
    VOICE_MEDIA_LIVEKIT_API_URL: 'http://127.0.0.1:9', VOICE_MEDIA_LIVEKIT_WEBSOCKET_URL: 'ws://127.0.0.1:9',
    VOICE_MEDIA_LIVEKIT_API_KEY: 'fixture-unused', VOICE_MEDIA_LIVEKIT_API_SECRET: nonce,
    VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK: 'true', GAIA_CONFIG_voiceMedia_backendModels: '{}',
    WORKSPACE_EXECUTOR_ENABLED: 'false', WORKSPACE_EXECUTOR_PROVIDER: 'docker',
    GAIA_DURABLE_RUNS_ENABLED: 'true', GAIA_RUN_RESULTS_ENABLED: 'true', TOOL_APPROVALS_ENABLED: 'true', WORKSPACE_EXECUTOR_JWT_SECRET: nonce,
    GAIA_CONFIG_tools_capabilities_workspace_enabled: 'true',
    GAIA_FIXTURE_WORKSPACE_DOCKER: String(workspaceDocker),
    GAIA_RUN_FULL_RUN_FAULT_ACCEPTANCE: String(fullRunFaults),
    ...(workspaceDocker ? {
      WORKSPACE_EXECUTOR_ENABLED: 'true', WORKSPACE_EXECUTOR_DURABLE_ENABLED: 'true',
      WORKSPACE_EXECUTOR_IMAGE: workspaceImage!,
    } : {}),
  };

  if (realProvider) Object.assign(env, realProviderCredentials, {
    GAIA_RUN_DURABLE_API_REAL_PROVIDER: realProvider,
    [`GAIA_CONTEXT_${realProvider.toUpperCase()}_MODEL`]: realProviderModel,
    [`${realProvider.toUpperCase()}_LLM_PROVIDER_ENABLED`]: 'true',
    GAIA_CONFIG_ai_llm_options_execution_context_contextWindowTokens: '128000',
  });

  if (fullRunFaults) {
    faultInfrastructure = await startFullRunFaultInfrastructure(directory);
    Object.assign(env, faultInfrastructure.environment);
    providerFaultServer = await startProviderFaultServer(directory);
    Object.assign(env, {
      AZURE_LLM_PROVIDER_ENABLED: 'true', AZURE_FOUNDRY_PROJECT_ENDPOINT: providerFaultServer.endpoint,
      AZURE_FOUNDRY_PROJECT_API_KEY: 'fixture-unused',
      GAIA_CONFIG_ai_llm_providers_azure_deployments: JSON.stringify({ 'fault-fixture': {
        template: 'gpt-6.1-sol', deploymentName: 'fault-fixture', api: 'responses',
      } }),
    });
  } else if (bullmq) {
    const redis = await startAcceptanceRedis(preserveEvidence ? directory : undefined);
    stopRedis = () => redis.stop();
    Object.assign(env, {
      REDIS_ENABLED: 'true',
      REDIS_URL: redis.url,
      QUEUE_PROVIDER: 'bullmq',
      GAIA_ROUTING_PROVIDER: 'redis',
      RUNS_QUEUE_ENABLED: 'true',
      RUNS_RECOVERY_QUEUE_ENABLED: 'true',
    });
  }

  // Choose a callback port before composition; no retained GAIA service is redirected.
  const port = await chooseBackendPort();
  assert(![3000, 3001].includes(port));
  const base = `http://127.0.0.1:${port}`;
  Object.assign(env, createAcceptanceAuthEnvironment(base), {
    PORT: String(port), API_BASE_URL: base, PUBLIC_API_BASE_URL: `${base}/api/v1`,
    FRONTEND_BASE_URL: base, ALLOWED_ORIGINS: base, FRONTEND_ALLOWED_URLS: base,
    AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY: base,
    WORKSPACE_EXECUTOR_CALLBACK_HTTP_URL: `http://host.docker.internal:${port}/api/v1`,
    WORKSPACE_EXECUTOR_CALLBACK_WEBSOCKET_URL: `ws://host.docker.internal:${port}/runner`,
  });
  if (fullRunFaults) {
    executorProxy = await createFaultProxy(port, '0.0.0.0');
    env.WORKSPACE_EXECUTOR_CALLBACK_WEBSOCKET_URL = `ws://host.docker.internal:${executorProxy.port}/runner`;
  }
  Object.assign(process.env, env);
  await writeFile(join(directory, 'config.yaml'), template);

  if (realProvider) {
    const scenario = await readFile(new URL('./ContextRetentionScenario.ts', import.meta.url));
    const guidance = await readFile(join(root, 'packages/backend-core/src/core/infrastructure/ai/llm/context/ContextCompactionInstructions.ts'));
    const compiledGuidance = await readFile(join(root, 'packages/backend-core/build/src/core/infrastructure/ai/llm/context/ContextCompactionInstructions.js'));
    console.log(JSON.stringify({
      phase: 'retention-fixture-version',
      provider: realProvider,
      model: realProviderModel,
      scenarioSha256: createHash('sha256').update(scenario).digest('hex'),
      guidanceSha256: createHash('sha256').update(guidance).digest('hex'),
      compiledGuidanceSha256: createHash('sha256').update(compiledGuidance).digest('hex'),
    }));
  }

  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'No vendor HTTP in this check');
    return nativeFetch(input, init);
  };


  console.log('Starting isolated durable API backend process');
  let backend = await startBackendProcess();
  stopBackend = () => backend.shutdown();
  let worker = bullmq ? await startBackendProcess(false, true) : undefined;
  stopWorker = () => worker?.shutdown() ?? Promise.resolve();

  async function restartExecutionProcess(restarted = false): Promise<void> {
    if (bullmq) {
      assert(worker);
      await worker.crash();
      worker = await startBackendProcess(restarted, true);
    } else {
      await backend.crash();
      backend = await startBackendProcess(restarted);
    }
  }

  console.log('Authenticating disposable test owner');

  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web' },
    body: JSON.stringify({ email: env.INITIAL_OWNER_EMAIL, password: env.INITIAL_OWNER_PASSWORD }),
  });
  assert.equal(login.status, 200);
  const { csrfToken } = await login.json() as { csrfToken: string };
  const headers = {
    cookie: login.headers.getSetCookie().map(value => value.split(';')[0]).join('; '),
    origin: base, 'x-gaia-client': 'gaia-web', 'x-gaia-csrf': csrfToken, 'Content-Type': 'application/json',
  };

  async function request<T = ApiRecord>(route: string, body?: unknown): Promise<T> {
    const response = await fetch(`${base}/api/v1${route}`, {
      headers, method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    });
    const value = await response.json();
    assert(response.ok, `${route}: ${response.status} ${JSON.stringify(value)}`);
    return value as T;
  }

  cleanupWorkspaces = async () => {
    if (!workspaceDocker) return;

    const { workspaces } = await request<{ workspaces: WorkspaceRun[] }>('/workspaces/runs');
    for (const workspace of workspaces) {
      if (workspace.parentRunId && !['retained', 'deleted'].includes(workspace.status)) {
        await request(`/runs/${workspace.parentRunId}/cancel`, {});
      }
      for (let attempt = 0; attempt < 120; attempt++) {
        const current = await request<WorkspaceRun>(`/workspaces/runs/${workspace.id}`);
        if (current.status === 'deleted' || current.status === 'retained' && !current.runnerId) break;
        await delay(250);
      }
      const response = await fetch(`${base}/api/v1/workspaces/runs/${workspace.id}`, {
        method: 'DELETE', headers, signal: AbortSignal.timeout(30_000),
      });
      assert.equal(response.status, 204, await response.text());
    }
  };

  async function waitFor(runId: string, predicate: (run: ApiRecord) => boolean) {
    for (let attempt = 0; attempt < 600; attempt++) {
      const run = await request(`/runs/${runId}`);
      if (predicate(run)) return run;
      assert(!['failed', 'cancelled'].includes(run.status ?? '') && run.statusDetail !== 'waiting_for_recovery', JSON.stringify(run));
      await delay(100);
    }
    throw new Error(`Run ${runId} timed out`);
  }

  const conversations = new Map<string, string>();

  async function waitForRetainedWorkspace(workspaceId: string): Promise<void> {
    for (let attempt = 0; attempt < 120; attempt++) {
      const workspace = await request<WorkspaceRun>(`/workspaces/runs/${workspaceId}`);
      if (workspace.status === 'retained' && !workspace.runnerId) return;
      await delay(250);
    }
    throw new Error('Workspace terminal cleanup did not retain its files and stop compute');
  }

  async function start(scenario: string, total: number, maxToolCallRounds: number | null, maxDurationMs?: number,
    attachment?: { conversationId: string; workspaceId: string }) {
    const conversation = attachment ? { id: attachment.conversationId }
      : await request('/conversations', { title: 'Durable API acceptance', model: 'durable-fixture/actions' });
    const run = await request('/runs', {
      conversationId: conversation.id, model: 'durable-fixture/actions', providerStreamingEnabled: true,
      content: [{ type: 'text', text: JSON.stringify({ scenario, total, next: 0,
        ...(attachment ? { workspaceId: attachment.workspaceId } : {}) }) }],
      ...(attachment ? { workspaceIds: [attachment.workspaceId] } : {}),
      tools: [{ name: scenario.startsWith('workspace') ? 'workspace' : 'durable-fixture-tool' }], execution: { durable: true, maxToolCallRounds, maxDurationMs,
        ...(scenario === 'compaction' ? { context: { mode: 'auto' } } : {}),
      },
    });
    conversations.set(String(run.runId), String(conversation.id));
    return String(run.runId);
  }

  if (fullRunFaults) {
    assert(faultInfrastructure && executorProxy && providerFaultServer);
    const { runFullRunFaultJourney } = await import('./FullRunFaultJourney.ts');
    await runFullRunFaultJourney({ request, start, waitForRetainedWorkspace, restartExecutionProcess,
      pauseExecutionProcess: () => worker!.shutdown(),
      infrastructure: faultInfrastructure, executorProxy, providerFaultServer, directory, workspaceImage: workspaceImage! });
  } else {
  console.log('Starting 105-round execution');
  const high = await start('rounds', 105, 105);
  await waitFor(high, run => run.status === 'completed');
  assert.equal(calls.get(high)?.length, 105);
  assert.equal((await request(`/runs/${high}/execution`)).consumedToolRounds, 105);

  const large = await start('large', 1, null);
  await waitFor(large, run => run.status === 'completed');
  const reference = resultReferences.get(large);
  assert(reference);
  const result = await request<{ output: { value: string } }>(
    `/runs/${large}/tool-results/${encodeURIComponent(reference.checkpointId)}/${encodeURIComponent(reference.providerCallId)}`,
  );
  assert.equal(result.output.value, 'x'.repeat(40_000));

  console.log('Discovering an original result without a retained reference');
  const discovered = await start('result-discovery', 3, null);
  await waitFor(discovered, run => run.status === 'completed');
  assert.deepEqual(calls.get(discovered), [0], 'Listing and reading cannot repeat the original action');
  assert.equal((await request(`/runs/${discovered}/execution`)).consumedToolRounds, 3);

  console.log('Starting approval continuation');
  const approval = await start('approval', 5, null);
  const waiting = await waitFor(approval, run => run.statusDetail === 'waiting_for_approval');
  assert.equal(calls.get(approval)?.length, 2);
  assert.equal((await request(`/runs/${approval}/execution`)).consumedToolRounds, 3);
  const recovery = await request(`/runs/${approval}/recovery`);
  const approvalId = recovery.pendingApproval?.approvalRequestId;
  assert(approvalId, JSON.stringify({ waiting, recovery }));
  console.log(`Killing ${bullmq ? 'worker' : 'backend'} process while approval is pending`);
  await restartExecutionProcess();
  assert.equal((await request(`/runs/${approval}/execution`)).consumedToolRounds, 3);
  await request(`/runs/${approval}/approvals/${approvalId}/approve`, {});
  await waitFor(approval, run => run.status === 'completed');
  assert.deepEqual(calls.get(approval), [0, 1, 2, 3, 4]);
  assert.equal((await request(`/runs/${approval}/execution`)).consumedToolRounds, 5);

  const restarted = await start('restart', 4, null);
  for (let attempt = 0; attempt < 100 && !completedBoundaries.has(restarted); attempt++) await delay(100);
  assert(completedBoundaries.has(restarted));
  assert.deepEqual(calls.get(restarted), [0]);
  console.log('Restarting execution process after a completed batch');
  await restartExecutionProcess(true);
  await waitFor(restarted, run => run.status === 'completed');
  assert.deepEqual(calls.get(restarted), [0, 1, 2, 3], 'Completed actions are not replayed after process death');

  const crashed = await start('crash', 2, null);
  for (let attempt = 0; attempt < 100 && !calls.has(crashed); attempt++) await delay(100);
  assert(calls.has(crashed));
  console.log('Restarting execution process during an in-flight action');
  await restartExecutionProcess(true);
  await waitFor(crashed, run => run.statusDetail === 'waiting_for_recovery');
  assert.deepEqual(calls.get(crashed), [0], 'In-flight actions are not replayed after process death');
  await request(`/runs/${crashed}/cancel`, {});
  await waitFor(crashed, run => run.status === 'cancelled');

  const compacted = await start('compaction', 24, null);
  await waitFor(compacted, run => run.status === 'completed');
  assert(((await request(`/runs/${compacted}/execution`)).compactions ?? 0) >= 3);
  const messages = await request<Array<{ role: string; content: Array<{ type: string; text?: string }> }>>(
    `/conversations/${conversations.get(compacted)}/messages`,
  );
  assert.equal(messages.length, 2);
  assert.deepEqual(messages.find(message => message.role === 'user')?.content, [
    { type: 'text', text: JSON.stringify({ scenario: 'compaction', total: 24, next: 0 }) },
  ]);
  assert.equal(calls.get(compacted)?.length, 24);

  const uncertain = await start('uncertain', 2, null);
  await waitFor(uncertain, run => run.statusDetail === 'waiting_for_recovery');
  assert.equal(calls.get(uncertain)?.length, 1);
  const refused = await fetch(`${base}/api/v1/runs/${uncertain}/resume`, {
    method: 'POST', headers, body: '{}', signal: AbortSignal.timeout(15_000),
  });
  assert.equal(refused.status, 409);
  await delay(200);
  assert.equal(calls.get(uncertain)?.length, 1, 'Resume cannot authorize replay of an unknown side effect');
  await request(`/runs/${uncertain}/cancel`, {});
  await waitFor(uncertain, run => run.status === 'cancelled');

  const expired = await start('approval', 5, null, 3_000);
  await waitFor(expired, run => run.statusDetail === 'waiting_for_approval');
  const deadlineResult = await waitFor(expired, run => run.statusDetail === 'waiting_for_budget');
  assert.equal(deadlineResult.status, 'running');
  assert.equal(deadlineResult.errorCode, 'execution_deadline_exceeded');
  assert.deepEqual(calls.get(expired), [0, 1], 'A deadline never approves pending actions');
  assert.equal((await request(`/runs/${expired}/execution`)).consumedToolRounds, 3);
  const expiredResume = await fetch(`${base}/api/v1/runs/${expired}/resume`, {
    method: 'POST', headers, body: '{}', signal: AbortSignal.timeout(15_000),
  });
  assert.equal(expiredResume.status, 409);
  await delay(200);
  assert.deepEqual(calls.get(expired), [0, 1], 'Resume cannot extend the original deadline or approve pending actions');
  await request(`/runs/${expired}/cancel`, {});
  await waitFor(expired, run => run.status === 'cancelled');

  const cancelled = await start('cancel', 4, null);
  for (let attempt = 0; attempt < 100 && !calls.has(cancelled); attempt++) await delay(100);
  assert(calls.has(cancelled));
  await request(`/runs/${cancelled}/cancel`, {});
  await waitFor(cancelled, run => run.status === 'cancelled');
  assert.equal(calls.get(cancelled)?.length, 1);

  if (workspaceDocker) {
    console.log('Starting real workspace tools before a combined backend/executor crash');
    // Earlier fault scenarios left the restarted marker set; start a fresh pre-crash fixture.
    await restartExecutionProcess(false);
    const workspaceRunId = await start('workspace', 8, null);
    for (let attempt = 0; attempt < 600 && !completedBoundaries.has(workspaceRunId); attempt++) await delay(100);
    assert(completedBoundaries.has(workspaceRunId), 'Workspace command must reach its durable completed boundary');
    assert.deepEqual(calls.get(workspaceRunId), [0, 1, 2, 3]);
    const creation = workspaceResults.get(workspaceRunId)?.find(result => result.round === 0)?.output as { runId: string };
    assert(creation?.runId);
    const workspaceId = creation.runId;
    const original = await request<WorkspaceRun>(`/workspaces/runs/${workspaceId}`);
    assert(original.durable && original.runnerId && original.storageId && original.stateStorageId);
    assert.equal(original.parentRunId, workspaceRunId);
    const { default: Docker } = await import('dockerode');
    const docker = new Docker();

    if (worker) await worker.crash();
    await backend.crash();
    await docker.getContainer(original.runnerId).kill({ signal: 'SIGKILL' });
    await docker.getVolume(original.storageId).inspect();
    await docker.getVolume(original.stateStorageId).inspect();
    backend = await startBackendProcess(true);
    if (bullmq) worker = await startBackendProcess(true, true);
    await waitFor(workspaceRunId, run => run.status === 'completed');
    const outcomes = workspaceResults.get(workspaceRunId)!;
    assert.equal((outcomes.find(result => result.round === 4)?.output as { content: string }).content, 'once\n');
    assert.match((outcomes.find(result => result.round === 5)?.output as { stdout: string }).stdout,
      /\/workspace\/project\s+once\s+persisted workspace bytes/);
    const publication = outcomes.find(result => result.round === 6)?.output as { artifacts: Array<{ mediaId: string }> };
    assert.equal(publication.artifacts.length, 1);
    const media = await request<{ signedUrl: string }>(`/media/${publication.artifacts[0].mediaId}`);
    const download = await fetch(media.signedUrl, { signal: AbortSignal.timeout(15_000) });
    assert.equal(download.status, 200);
    assert.equal(await download.text(), 'persisted workspace bytes');
    assert.deepEqual(calls.get(workspaceRunId), [0, 1, 2, 3, 4, 5, 6, 7], 'Only new workspace rounds should be dispatched');

    const replacement = await request<WorkspaceRun>(`/workspaces/runs/${workspaceId}`);
    assert((replacement.generation ?? 0) > (original.generation ?? 0), 'Executor generation must advance');
    assert.equal(replacement.storageId, original.storageId);
    assert.equal(replacement.stateStorageId, original.stateStorageId);
    assert.equal((await request(`/runs/${workspaceRunId}/execution`)).consumedToolRounds, 8);
    console.log(JSON.stringify({
      phase: 'combined-backend-workspace-recovery', workspaceRunId, workspaceId,
      backendKilled: true, executorKilled: true, completedCommandNotReplayed: true,
      retainedFileAndWorkingDirectory: true, artifactBytesVerified: true,
      originalGeneration: original.generation, replacementGeneration: replacement.generation,
      workspaceRounds: calls.get(workspaceRunId),
      restoredResultRounds: outcomes.filter(result => result.resumed).map(result => result.round),
    }));

    console.log('Reattaching the retained workspace after artifact publication and another API restart');
    await waitForRetainedWorkspace(workspaceId);
    await backend.crash();
    backend = await startBackendProcess(true);
    const persistedMedia = await request<{ signedUrl: string }>(`/media/${publication.artifacts[0].mediaId}`);
    const persistedDownload = await fetch(persistedMedia.signedUrl, { signal: AbortSignal.timeout(15_000) });
    assert.equal(persistedDownload.status, 200);
    assert.equal(await persistedDownload.text(), 'persisted workspace bytes');
    const conversationId = conversations.get(workspaceRunId);
    assert(conversationId);
    const laterRunId = await start('workspace-later', 3, null, undefined, { conversationId, workspaceId });
    await waitFor(laterRunId, run => run.status === 'completed');
    const laterOutcomes = workspaceResults.get(laterRunId)!;
    assert.equal(laterOutcomes.length, 3);
    assert((laterOutcomes[0].output as { files: string[] }).files.includes('counter.txt'));
    assert.equal((laterOutcomes[1].output as { content: string }).content, 'once\n');
    assert.match((laterOutcomes[2].output as { stdout: string }).stdout,
      /\/workspace\/project\s+once\s+persisted workspace bytes/);
    const reattached = await request<WorkspaceRun>(`/workspaces/runs/${workspaceId}`);
    assert.equal(reattached.parentRunId, laterRunId);
    assert.equal(reattached.storageId, original.storageId);
    assert.equal(reattached.stateStorageId, original.stateStorageId);
    assert((reattached.generation ?? 0) > (replacement.generation ?? 0));
    assert.deepEqual(calls.get(laterRunId), [0, 1, 2]);
    console.log(JSON.stringify({ phase: 'later-run-workspace-attachment', laterRunId, workspaceId,
      artifactAfterApiRestart: true, attachedCommands: 3, retainedFileAndWorkingDirectory: true }));
  }

  if (realProvider) {
    const { runRetentionJourney, runBuiltinRetentionSmoke } = await import('./RunRetentionJourney.ts');
    await runBuiltinRetentionSmoke(request, id => backend.seedRetentionHistory(id));
    await runRetentionJourney({ provider: realProvider, request, restart: () => restartExecutionProcess(true) });
  }

  console.log(JSON.stringify({
    queue: bullmq ? 'bullmq' : 'memory',
    highRounds: 105,
    finalAnswerAtLimit: true,
    originalLargeResultRetrieved: true,
    originalResultDiscoveredAndRead: true,
    approvalResume: true,
    backendProcessRestart: !bullmq,
    workerProcessRestart: bullmq,
    completedBatchNotReplayed: true,
    interruptedBatchNotReplayed: true,
    multipleCompactions: true,
    historyRetained: true,
    uncertainActionNotReplayed: true,
    approvalDeadline: true,
    cancellation: true,
    combinedBackendWorkspaceRecovery: workspaceDocker,
  }));
  }
} catch (error) {
  acceptanceErrors.push(error);
  console.error('Durable API acceptance failed', error);
} finally {
  try {
    try {
      try {
        if (!fullRunFaults || !acceptanceErrors.length) await cleanupWorkspaces();
      } catch (error) {
        acceptanceErrors.push(error);
        console.error('API workspace cleanup failed; removing exact owned Docker resources after shutdown', error);
      }
    } finally {
      for (const stopProcess of [stopWorker, stopBackend]) {
        try { await stopProcess(); } catch (error) { acceptanceErrors.push(error); }
      }
    }
  } finally {
    try {
      await executorProxy?.close();
      await providerFaultServer?.close();
      await stopRedis();
      if (fullRunFaults && acceptanceErrors.length) {
        const { preserveFaultWorkspaces } = await import('./FullRunFaultJourney.ts');
        await preserveFaultWorkspaces(directory, faultInfrastructure);
      } else {
        await removeOwnedDockerWorkspaces();
      }
      await faultInfrastructure?.close(acceptanceErrors.length > 0);
    } catch (error) {
      acceptanceErrors.push(error);
    } finally {
      const owned = resolve(directory);
      assert.equal(dirname(owned), resolve(tmpdir()));
      assert(owned.split(/[\\/]/).at(-1)?.startsWith('gaia-durable-api-'));
      if (fullRunFaults) {
        await writeFile(join(directory, 'fault-terminal.json'), JSON.stringify({
          status: acceptanceErrors.length ? 'FAILED' : 'PASS', observedAt: new Date().toISOString(),
          errors: acceptanceErrors.map(error => error instanceof Error ? error.message : String(error)),
        }, null, 2));
        console.log(JSON.stringify({ phase: 'full-run-fault-terminal', directory, status: acceptanceErrors.length ? 'FAILED' : 'PASS' }));
      } else if (preserveEvidence) {
        await writeFile(join(directory, 'acceptance-terminal.json'), JSON.stringify({
          status: acceptanceErrors.length ? 'FAILED' : 'PASS', observedAt: new Date().toISOString(),
          errors: acceptanceErrors.map(error => error instanceof Error ? error.message : String(error)),
        }, null, 2));
        console.log(JSON.stringify({ phase: 'durable-api-evidence-retained', directory, status: acceptanceErrors.length ? 'FAILED' : 'PASS' }));
      } else await rm(owned, { recursive: true, force: true });
    }
  }
}

if (acceptanceErrors.length === 1) throw acceptanceErrors[0];
if (acceptanceErrors.length > 1) throw new AggregateError(acceptanceErrors, 'Durable API acceptance and cleanup failed');
