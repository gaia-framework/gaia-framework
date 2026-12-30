import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import type { LLMProviderFactoryRegistration } from '../../../src/core/domain/ports/ai/llm/LLMProviderFactory.js';
import type { MessageContentInput, ToolInvocationContentItem } from '../../../src/core/domain/models/messages/Message.js';
import type { WorkspaceRunAppService } from '../../../src/shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { RunApprovalJsonValue } from '../../../src/core/domain/models/runs/RunApproval.js';
import type { LLMResponseOptions } from '../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import type { ApprovalAwareToolCallCoordinator, ProviderToolCallOutcome } from '../../../src/core/domain/services/runs/ApprovalAwareToolCallCoordinator.js';
import type { LLMExecutionEvent } from '../../../src/core/domain/models/messages/MessageEvent.js';
import { createAcceptanceAuthEnvironment } from '../approvals/support/acceptanceAuthEnvironment.ts';
import { clearDockerAcceptanceEnvironment } from '../support/dockerAcceptanceEnvironment.ts';
import { createWorkspaceArtifactStorage } from './support/workspaceArtifactStorage.ts';

assert.equal(process.env.GAIA_RUN_WORKSPACE_DOCKER_ACCEPTANCE, 'true', 'Explicit Docker acceptance opt-in is required');
const previewPort = Number(process.env.GAIA_CODE_PREVIEW_PORT);
const codeMode = process.env.GAIA_CODE_ACCEPTANCE;
const discovery = !!codeMode && process.env.GAIA_CODE_DISCOVERY === 'true';
const speech = !!codeMode && process.env.GAIA_CODE_VOICE === 'true';
const liveKey = codeMode === 'live' || speech ? process.env.OPENAI_API_KEY : undefined;
if (codeMode) {
  assert(['fixture', 'live'].includes(codeMode));
  if (codeMode === 'live' || speech) assert(liveKey);
}
const image = process.env.WORKSPACE_EXECUTOR_TEST_IMAGE;
assert(image, 'Build the candidate image and set WORKSPACE_EXECUTOR_TEST_IMAGE');

const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const directory = await mkdtemp(join(tmpdir(), 'gaia-workspace-acceptance-'));
const nonce = randomBytes(24).toString('hex');
// Capture only explicitly selected test storage settings before clearing application config.
let artifactStorage: ReturnType<typeof createWorkspaceArtifactStorage> | undefined;
const ownedWorkspaces = new Set<string>();
const results: Array<{ name: string; status: string; output: unknown }> = [];
let workspaceService: WorkspaceRunAppService | undefined;
let stopBackend = () => Promise.resolve();

async function finishOwnedWorkspaces(): Promise<void> {
  const service = workspaceService;
  if (!service) {
    assert.equal(ownedWorkspaces.size, 0, 'Workspace service was not initialized');
    return;
  }

  const finished = await Promise.allSettled([...ownedWorkspaces].map(async runId => {
    const workspace = await service.getRun(runId);
    if (!workspace || workspace.status === 'deleted') return;

    await service.finishRun(runId);
    if (workspace.durable) await service.deleteRetainedRun!(runId, workspace.userId);
  }));
  assert(finished.every(item => item.status === 'fulfilled'), 'Failed to finish a task-owned workspace');
}

function clearFixtureEnvironment(template: string) {
  // This standalone check owns its environment, database, auth keys and blob store.
  clearDockerAcceptanceEnvironment(process.env);
  for (const match of template.matchAll(/\$\{([A-Z0-9_]+)(?::-.*?)?\}/g)) {
    if (match[1].endsWith('_ENABLED')) process.env[match[1]] = 'false';
    if (match[1].endsWith('_API_KEY') && !match[1].endsWith('_ALLOW_API_KEY')) {
      process.env[match[1]] = 'fixture-unused';
    }
  }
}

async function runAcceptance(image: string) {
  artifactStorage = createWorkspaceArtifactStorage(directory, nonce);
  const template = await readFile(join(root, 'apps/backend/config.yaml'), 'utf8');

  clearFixtureEnvironment(template);

  const env: Record<string, string> = {
    HOST: '0.0.0.0', PORT: '0', USE_HTTPS: 'false',
    NODE_ENV: 'development', GAIA_ENV: 'development', GAIA_FRAMEWORK_CONFIG_DIR: directory,
    GAIA_DEPLOYMENT_MODE: 'standalone', GAIA_PROCESS_ROLE: 'combined',
    DATABASE_TYPE: 'sqlite', SQLITE_FILENAME: join(directory, 'candidate.sqlite'),
    DATABASE_MIGRATIONS_MODE: 'auto', REDIS_ENABLED: 'false', QUEUE_PROVIDER: 'memory',
    GAIA_ROUTING_PROVIDER: 'local', GAIA_RATE_LIMIT_PROVIDER: 'memory',
    INITIAL_OWNER_EMAIL: `workspace-${nonce}@example.test`, INITIAL_OWNER_PASSWORD: `Fixture-${nonce}!`,
    GAIA_AUTH_EMAIL_ENABLED: 'true', GAIA_ACCESS_MODE: 'restricted',
    PASSWORD_RESET_TOKEN_HMAC_KEY: nonce, EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: nonce,
    IDENTITY_LINK_TOKEN_HMAC_KEY: nonce,
    TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    ...artifactStorage.environment,
    ENABLE_KNOWLEDGE_GRAPH: 'false', OTEL_ENABLED: 'false', OTEL_SDK_DISABLED: 'true', LOG_LEVEL: 'error',
    OPENAI_API_KEY: liveKey ?? 'fixture-unused', OPENAI_LLM_PROVIDER_ENABLED: 'true',
    DEFAULT_MODEL: 'workspace-fixture/actions',
    AZURE_SPEECH_KEY: 'fixture-unused', AZURE_SPEECH_REGION: 'eastus',
    AWS_DEFAULT_REGION: 'us-east-1', AWS_EC2_METADATA_DISABLED: 'true',
    VOICE_MEDIA_LIVEKIT_API_URL: 'http://127.0.0.1:9', VOICE_MEDIA_LIVEKIT_WEBSOCKET_URL: 'ws://127.0.0.1:9',
    VOICE_MEDIA_LIVEKIT_API_KEY: 'fixture-unused', VOICE_MEDIA_LIVEKIT_API_SECRET: nonce,
    VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK: 'true', GAIA_CONFIG_voiceMedia_backendModels: '{}',
    WORKSPACE_EXECUTOR_ENABLED: 'true', WORKSPACE_EXECUTOR_PROVIDER: 'docker',
    WORKSPACE_EXECUTOR_IMAGE: image, WORKSPACE_EXECUTOR_JWT_SECRET: nonce,
    GAIA_DURABLE_RUNS_ENABLED: 'true', WORKSPACE_EXECUTOR_DURABLE_ENABLED: 'true',
    GAIA_CONFIG_tools_capabilities_workspace_enabled: 'true',
  };

  if (discovery) env.LOCAL_AGENT_TOOL_ENABLED='true';
  if (speech) Object.assign(env, {
    GPT_LIVE_ENABLED:'true', GPT_LIVE_CLIENT_TRANSPORT:'websocket',
    VOICE_MEDIA_WORKER_MODE:'supervised',VOICE_MEDIA_WORKER_MAX_SESSIONS:'1',
    GAIA_CONFIG_ai_speech_live_sessionMs:'60000',
    GAIA_CONFIG_voiceMedia_backendModels:JSON.stringify({intent:'openai/gpt-6-luna',run:'openai/gpt-6-luna'}),
  });
  // Choose a callback port before composition; no retained GAIA service is redirected.
  const { createServer } = await import('node:net');
  const reservation = createServer();
  await new Promise<void>(done => reservation.listen(0, '127.0.0.1', done));
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>(done => reservation.close(() => done()));
  assert(![3000, 3001].includes(port));
  const base = `http://127.0.0.1:${port}`;
  Object.assign(env, createAcceptanceAuthEnvironment(base), {
    PORT: String(port), API_BASE_URL: base, PUBLIC_API_BASE_URL: `${base}/api/v1`,
    FRONTEND_BASE_URL: base, ALLOWED_ORIGINS: base, FRONTEND_ALLOWED_URLS: base,
    AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY: base,
    WORKSPACE_EXECUTOR_CALLBACK_HTTP_URL: `http://host.docker.internal:${port}/api/v1`,
    WORKSPACE_EXECUTOR_CALLBACK_WEBSOCKET_URL: `ws://host.docker.internal:${port}/runner`,
  });
  if (codeMode) {
    env.GAIA_CONFIG_tools_capabilities_scheduledTasks_enabled = 'true';
    env.MEMORY_SEMANTIC_MODE = 'disabled';
  }
  Object.assign(process.env, env);
  await writeFile(join(directory, 'config.yaml'), template);

  interface WorkspaceStep {
    name: string;
    args: Record<string, unknown>;
  }

  interface WorkspaceContinuation {
    steps: WorkspaceStep[];
    index: number;
    activeWorkspace: string | null;
  }

  function updateInvocation(content: MessageContentInput[], invocation: ToolInvocationContentItem): void {
    const index = content.findIndex(item => item.type === 'tool_invocation'
      && item.toolInvocationId === invocation.toolInvocationId);

    if (index >= 0) content[index] = invocation;
    else content.push(invocation);
  }

  function recordOutcome(step: WorkspaceStep, outcome: ProviderToolCallOutcome, activeWorkspace?: string): string | undefined {
    results.push({ name: step.name, status: outcome.status, output: outcome.output });
    if (step.name !== 'workspace_run_start' || outcome.status !== 'completed') return activeWorkspace;

    const created = outcome.output as { runId: string };
    ownedWorkspaces.add(created.runId);
    return created.runId;
  }

  async function* executeStep(
    toolCalls: ApprovalAwareToolCallCoordinator<WorkspaceContinuation>,
    options: LLMResponseOptions,
    step: WorkspaceStep,
    content: MessageContentInput[],
    activeWorkspace?: string,
    continuation?: WorkspaceContinuation,
  ): AsyncGenerator<LLMExecutionEvent, string | undefined> {
    assert(options.runId && options.toolExecutionContext);
    const args = { ...step.args };
    if (args.runId === '$workspace') args.runId = activeWorkspace;

    for await (const event of toolCalls.execute({
      runId: options.runId, userId: options.userId, model: options.model,
      baseMessageCount: 0, selectedTools: options.tools ?? [],
      calls: [{ providerCallId: continuation ? `${options.runId}:${continuation.index}` : randomUUID(), toolName: step.name, arguments: args as RunApprovalJsonValue }],
      continuation: continuation ?? { steps: [step], index: 0, activeWorkspace: activeWorkspace ?? null },
      context: options.toolExecutionContext, abortSignal: options.abortSignal,
    })) {
      assert(event.kind !== 'approval_required', 'Workspace fixture expects ungated sandbox tools');
      if (event.kind === 'tool_invocation') {
        updateInvocation(content, event.toolInvocation);
        yield {
          type: 'message.tool_invocation.updated', event: 'message.tool_invocation.updated',
          toolInvocation: event.toolInvocation
        };
      }
      if (event.kind === 'completed') {
        const outcome = event.outcomes[0];
        assert(outcome);
        activeWorkspace = recordOutcome(step, outcome, activeWorkspace);
      }
    }

    return activeWorkspace;
  }

  const provider: LLMProviderFactoryRegistration<WorkspaceContinuation> = {
    id: 'workspace-fixture',
    toolApprovals: { continuationCodec: {
      version: 1,
      encode: value => [structuredClone(value) as unknown as RunApprovalJsonValue],
      decode: values => {
        const value = values[0] as unknown as WorkspaceContinuation;
        assert(value && Array.isArray(value.steps) && Number.isSafeInteger(value.index));
        return value;
      },
    } },
    create: ({ toolCalls }) => ({
      id: 'workspace-fixture',
      getModels: () => Promise.resolve([{
        id: 'workspace-fixture/actions', providerModel: 'workspace-fixture/actions',
        displayName: 'Workspace fixture', provider: 'Fixture', type: 'llm' as const, maxContextLength: 32768
      }]),
      isValidModel: model => Promise.resolve(model === 'workspace-fixture/actions'),
      getResponse: () => Promise.reject(new Error('Use the streaming fixture')),
      async *getResponseStream(options) {
        assert(options.runId && options.toolExecutionContext);
        const text = options.messages.at(-1)?.content.find(item => item.type === 'text');
        assert(text?.type === 'text');
        const readSteps = (input: string): WorkspaceStep[] => {
          if (codeMode && input === 'fixture:provider-offline') {
            throw new Error('Fixture provider unavailable');
          }
          return JSON.parse(input) as WorkspaceStep[];
        };
        const steps = readSteps(text.text);
        const content: MessageContentInput[] = [];
        let state: WorkspaceContinuation = { steps, index: 0, activeWorkspace: null };
        const session = options.toolExecutionContext.executionSession;

        if (options.approvalResumeCheckpoint) {
          for await (const event of toolCalls.resume({
            checkpoint: options.approvalResumeCheckpoint, model: options.model,
            selectedTools: options.tools ?? [], context: options.toolExecutionContext,
            abortSignal: options.abortSignal,
          })) {
            if (event.kind === 'tool_invocation') updateInvocation(content, event.toolInvocation);
            if (event.kind === 'completed') {
              state = event.continuation;
              state.activeWorkspace = recordOutcome(state.steps[state.index], event.outcomes[0], state.activeWorkspace ?? undefined) ?? null;
              state.index += 1;
            }
          }
        }

        while (state.index < state.steps.length) {
          if (session) {
            [state] = await session.prepareRequest({ provider: 'external:workspace-fixture', model: options.model, codecVersion: 1 }, [state]);
            session.toolRoundBudget.consume();
          }

          const step = state.steps[state.index];
          // Delegation consumes the current step before starting the next command.
          state.activeWorkspace = (yield* executeStep(toolCalls, options, step, content, state.activeWorkspace ?? undefined, state)) ?? null;
          state.index += 1;
        }

        if (session) await session.prepareRequest({ provider: 'external:workspace-fixture', model: options.model, codecVersion: 1 }, [state]);

        content.push({ type: 'text', text: 'Workspace fixture journey finished.' });
        yield { type: 'message.completed', event: 'message.completed', message: { role: 'assistant', content } };
      },
    }),
  };

  console.log('Loading candidate backend');
  const { createGaiaBackend } = await import(new URL('../../../build/src/index.js', import.meta.url).href);
  const { getActiveContainer } = await import(new URL('../../../build/src/infrastructure/runtime/runtimeContext.js', import.meta.url).href);
  const { WorkspaceTypes } = await import(new URL('../../../build/src/modules/workspaces/infrastructure/di/types.js', import.meta.url).href);
  const selectedStorage = artifactStorage;
  // Install after compiled imports: optional provider imports can perform initialization HTTP.
  const pilot = codeMode ? await import('../code/CodePilot.ts') : undefined;
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (liveKey && url.origin === 'https://api.openai.com') {
      return pilot!.vendorRequest(nativeFetch, input, init);
    }
    assert([base, selectedStorage.deliveryOrigin].includes(url.origin), 'Only fixture API and selected artifact storage HTTP are permitted');
    return nativeFetch(input, init);
  };
  await artifactStorage.prepare();
  const backend = createGaiaBackend().addLLMProviderFactory(provider);
  const code = pilot?.createPilot(ownedWorkspaces, getActiveContainer);
  if (code) backend.addTool(code.tool);
  stopBackend = () => backend.shutdown();
  console.log('Starting isolated backend');
  await backend.start();
  console.log('Logging into disposable owner account');
  workspaceService = getActiveContainer().get(WorkspaceTypes.WorkspaceRunAppService);

  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web' },
    body: JSON.stringify({ email: env.INITIAL_OWNER_EMAIL, password: env.INITIAL_OWNER_PASSWORD }),
  });
  assert.equal(login.status, 200);
  const { csrfToken } = await login.json() as { csrfToken: string };
  const headers = {
    cookie: login.headers.getSetCookie().map(value => value.split(';')[0]).join('; '),
    origin: base, 'x-gaia-client': 'gaia-web', 'x-gaia-csrf': csrfToken, 'Content-Type': 'application/json'
  };

  async function request(route: string, body?: unknown) {
    const response = await fetch(`${base}/api/v1${route}`, {
      headers, method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000)
    });
    const value = await response.json() as Record<string, unknown>;
    assert(response.ok, `${route}: ${response.status} ${JSON.stringify(value)}`);
    return value;
  }

  if (code) {
    if (discovery) {
      const { default: types } = await import(
        new URL('../../../build/src/core/infrastructure/di/types.js', import.meta.url).href
      );
      const users = getActiveContainer().get(types.UserAppService);
      const [owner] = await users.findByRole('owner');
      const chat = await request('/conversations', { title: 'Pairing', model: 'workspace-fixture/actions' });
      const session = await request('/sessions/local-agent', { label: 'Calendar', conversationId: chat.id });
      assert(typeof session.sessionId === 'string');
      const { discover } = await import('../code/fixtures/discovery.ts');
      await discover(base, login, directory, owner.id, session.sessionId,
        getActiveContainer().get(types.LocalAgentToolService));
    }
    const voice = speech ? (await import('../code/fixtures/speech.ts')).speechProbe(base, login, directory) : undefined;
    await code.prove(request, workspaceService!, codeMode === 'live', previewPort, voice);
    return;
  }

  const conversation = await request('/conversations', {
    title: 'Disposable Workspace acceptance', model: 'workspace-fixture/actions',
  });
  const conversationId = conversation.id;
  assert(typeof conversationId === 'string');

  async function waitForRun(runId: string, attempt = 0): Promise<string> {
    const current = await request(`/runs/${runId}`);
    if (['completed', 'failed', 'cancelled', 'timeout'].includes(String(current.status))) {
      assert.equal(current.status, 'completed', JSON.stringify(current));
      return runId;
    }
    if (attempt >= 119) throw new Error('Workspace AI Run deadline exceeded');

    await delay(250);
    return waitForRun(runId, attempt + 1);
  }

  async function run(steps: WorkspaceStep[], workspaceIds?: string[]) {
    const created = await request('/runs', {
      conversationId, model: 'workspace-fixture/actions',
      tools: [{ name: 'workspace' }], providerStreamingEnabled: true,
      content: [{ type: 'text', text: JSON.stringify(steps) }],
      execution: { durable: true, maxToolCallRounds: 100 }, workspaceIds,
    });
    assert(typeof created.runId === 'string');
    return waitForRun(created.runId);
  }

  const firstRun = await run([
    { name: 'workspace_run_start', args: {} },
    { name: 'workspace_exec', args: { runId: '$workspace', command: 'mkdir -p project' } },
    { name: 'workspace_cd', args: { runId: '$workspace', path: 'project' } },
    { name: 'workspace_write_file', args: { runId: '$workspace', path: 'note.txt', content: 'iteration one' } },
    { name: 'workspace_read_file', args: { runId: '$workspace', path: 'note.txt' } },
    { name: 'workspace_exec', args: { runId: '$workspace', command: 'pwd && cat note.txt' } },
    { name: 'workspace_move_file', args: { runId: '$workspace', sourcePath: 'note.txt', destinationPath: 'renamed.txt' } },
    { name: 'workspace_read_file', args: { runId: '$workspace', path: 'renamed.txt' } },
    { name: 'workspace_delete_file', args: { runId: '$workspace', path: 'renamed.txt' } },
    { name: 'workspace_list_files', args: { runId: '$workspace', path: '.' } },
    { name: 'workspace_write_file', args: { runId: '$workspace', path: '/workspace/artifacts/result.txt', content: 'verified deliverable' } },
    { name: 'workspace_artifacts_publish', args: { runId: '$workspace', artifacts: [{ path: 'artifacts/result.txt' }] } },
    { name: 'workspace_run_status', args: { runId: '$workspace' } },
  ]);
  assert(results.every(item => item.status === 'completed'), JSON.stringify(results));
  const read = results.find(item => item.name === 'workspace_read_file')?.output as { content: string };
  assert.equal(read.content, 'iteration one');
  const shell = results.filter(item => item.name === 'workspace_exec')[1].output as { stdout: string };
  assert.match(shell.stdout, /\/workspace\/project\s+iteration one/);
  const workspaceId = [...ownedWorkspaces][0];
  const stored = await workspaceService!.getRun(workspaceId);
  assert(stored);
  assert.equal(stored?.parentRunId, firstRun);
  const { default: Docker } = await import('dockerode');
  const docker = new Docker();

  const publication = results.find(item => item.name === 'workspace_artifacts_publish')?.output as {
    artifacts: Array<{ mediaId: string }>;
  };
  assert.equal(publication.artifacts.length, 1);
  const mediaId = publication.artifacts[0].mediaId;

  async function verifyArtifactDownload() {
    const media = await request(`/media/${mediaId}`);
    assert(typeof media.signedUrl === 'string');
    assert.equal(new URL(media.signedUrl).origin, selectedStorage.deliveryOrigin ?? base);
    const download = await fetch(media.signedUrl, { signal: AbortSignal.timeout(15_000) });
    assert.equal(download.status, 200);
    const expected = Buffer.from('verified deliverable');
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), expected);
    await selectedStorage.verifyStoredBytes(media.signedUrl, expected);
  }

  await verifyArtifactDownload();

  async function waitForRetained(id = workspaceId) {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const workspace = await workspaceService!.getRun(id);
      if (workspace?.status === 'retained' && !workspace.runnerId) return workspace;
      await delay(250);
    }
    throw new Error('Terminal Run did not stop workspace compute');
  }

  const retained = await waitForRetained();
  assert(retained.storageId && retained.stateStorageId);
  await docker.getVolume(retained.storageId).inspect();
  await docker.getVolume(retained.stateStorageId).inspect();
  assert.equal((await docker.listContainers({ all: true })).filter(container =>
    container.Names.some(name => name.includes(workspaceId))).length, 0);

  const independentOffset = results.length;
  const independentRun = await run([
    { name: 'workspace_run_start', args: {} },
    { name: 'workspace_write_file', args: { runId: '$workspace', path: 'note.txt', content: 'independent workspace' } },
    { name: 'workspace_read_file', args: { runId: '$workspace', path: 'note.txt' } },
  ]);
  assert(results.slice(independentOffset).every(item => item.status === 'completed'));
  assert.equal((results[independentOffset + 2].output as { content: string }).content, 'independent workspace');
  assert.equal(ownedWorkspaces.size, 2);
  const independentId = [...ownedWorkspaces].find(id => id !== workspaceId);
  assert(independentId);
  const independent = await waitForRetained(independentId);
  assert.equal(independent.parentRunId, independentRun);
  assert.notEqual(independent.storageId, retained.storageId);
  await workspaceService!.deleteRetainedRun!(independentId, independent.userId);

  const execution = await request(`/runs/${firstRun}/execution`);
  assert.equal(execution.consumedToolRounds, 13);
  const offset = results.length;
  const secondRun = await run([
    { name: 'workspace_read_file', args: { runId: workspaceId, path: '/workspace/artifacts/result.txt' } },
    { name: 'workspace_write_file', args: { runId: workspaceId, path: 'continued.txt', content: 'iteration two' } },
    { name: 'workspace_exec', args: { runId: workspaceId, command: 'pwd && cat continued.txt' } },
  ], [workspaceId]);
  assert.notEqual(secondRun, firstRun);
  assert(results.slice(offset).every(item => item.status === 'completed'), JSON.stringify(results.slice(offset)));
  assert.equal((results[offset].output as { content: string }).content, 'verified deliverable');
  assert.match((results[offset + 2].output as { stdout: string }).stdout, /\/workspace\/project\s+iteration two/);
  const reattached = await waitForRetained();
  assert.equal(reattached.parentRunId, secondRun);
  assert((reattached.generation ?? 0) > (retained.generation ?? 0));
  assert.equal(reattached.storageId, retained.storageId);

  const deletion = await fetch(`${base}/api/v1/workspaces/runs/${workspaceId}`, {
    method: 'DELETE', headers, signal: AbortSignal.timeout(30_000),
  });
  assert.equal(deletion.status, 204, await deletion.text());
  assert.equal((await workspaceService!.getRun(workspaceId))?.status, 'deleted');
  await assert.rejects(docker.getVolume(retained.storageId).inspect(), { statusCode: 404 });
  await assert.rejects(docker.getVolume(retained.stateStorageId).inspect(), { statusCode: 404 });
  await verifyArtifactDownload();

  console.log(JSON.stringify({
    durable: true, firstRun, secondRun, workspaceId, rounds: execution.consumedToolRounds,
    artifactStorage: selectedStorage.provider, artifactBytesVerified: true,
    retainedAfterTerminal: true, explicitLaterRunAttachment: true, workingDirectoryRestored: true,
    artifactSurvivesStorageDeletion: true, actions: results.map(({ name, status }) => ({ name, status })),
  }, null, 2));
}

try {
  await runAcceptance(image);
} finally {
  try {
    await finishOwnedWorkspaces();
  } finally {
    try {
      await stopBackend();
    } finally {
      try {
        await artifactStorage?.cleanup();
      } finally {
        const owned = resolve(directory);
        assert.equal(dirname(owned), resolve(tmpdir()));
        assert(owned.split(/[\\/]/).at(-1)?.startsWith('gaia-workspace-acceptance-'));
        await rm(owned, { recursive: true, force: true });
      }
    }
  }
}
