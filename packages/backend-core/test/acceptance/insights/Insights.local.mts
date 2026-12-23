import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createAcceptanceAuthEnvironment } from '../approvals/support/acceptanceAuthEnvironment.js';

if (!process.env.OPENAI_API_KEY) throw new Error('This live test uses a configured OpenAI account.');
const app = fileURLToPath(new URL('../../../../../apps/backend/', import.meta.url));
const directory = await mkdtemp(join(tmpdir(), 'gaia-insights-acceptance-'));
async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>((done) => server.close(() => done()));
  return address.port;
}
const port = Number(process.env.GAIA_INSIGHTS_TEST_PORT) || (await freePort());
const base = 'http://127.0.0.1:' + port;
const email = 'insights-test@example.invalid';
const password = 'Gaia-1!' + randomBytes(24).toString('hex');
const model = process.env.GAIA_MEMORY_ACCEPTANCE_MODEL ?? 'openai/gpt-5.4-mini';
const voice = process.argv.includes('--voice');
const activity = process.argv.includes('--activity');
if (activity) assert(process.env.GAIA_INSIGHTS_FIXTURE_FILE, 'Supply a disposable fixture path.');
const env: NodeJS.ProcessEnv = {
  // Deliberately exclude workstation database, auth, OAuth, and deployment credentials.
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  TEMP: directory,
  TMP: directory,
  TMPDIR: directory,
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  ...createAcceptanceAuthEnvironment('isolated-memory-acceptance'),
  GAIA_FRAMEWORK_CONFIG_DIR: directory,
  NODE_ENV: 'development',
  GAIA_ENV: 'development',
  PORT: String(port),
  HOST: '127.0.0.1',
  API_BASE_URL: base,
  PUBLIC_API_BASE_URL: base + '/api/v1',
  FRONTEND_BASE_URL: process.env.GAIA_INSIGHTS_FRONTEND ?? base,
  ALLOWED_ORIGINS: process.env.GAIA_INSIGHTS_FRONTEND ?? base,
  PROACTIVE_INTELLIGENCE_ENABLED: 'true',
  PROACTIVE_INTELLIGENCE_SHADOW: 'false',
  PROACTIVE_INTELLIGENCE_INTERRUPTION_CATEGORIES: 'commitment',
  PROACTIVE_INTELLIGENCE_ACTIONS_ENABLED: 'true',
  PROACTIVE_INTELLIGENCE_MODEL: model,
  INSIGHTS_TOOL_ENABLED: 'true',
  GAIA_CONFIG_tools_capabilities_scheduledTasks_enabled: 'true',
  PROACTIVE_INTELLIGENCE_RECONCILE_INTERVAL_MS: '1500',
  USE_HTTPS: 'false',
  GAIA_DEPLOYMENT_MODE: 'standalone',
  GAIA_PROCESS_ROLE: 'combined',
  DATABASE_TYPE: 'sqlite',
  SQLITE_FILENAME: join(directory, 'test.sqlite'),
  DATABASE_MIGRATIONS_MODE: 'auto',
  REDIS_ENABLED: 'false',
  QUEUE_PROVIDER: 'memory',
  GAIA_ROUTING_PROVIDER: 'local',
  GAIA_RATE_LIMIT_PROVIDER: 'memory',
  BLOB_STORAGE_ENABLED: 'false',
  EMAIL_ENABLED: 'false',
  ENABLE_KNOWLEDGE_GRAPH: 'false',
  MCP_ENABLED: 'false',
  RUNTIME_EXECUTOR_ENABLED: 'false',
  CODE_REVIEW_ENABLED: 'false',
  OTEL_ENABLED: 'false',
  INITIAL_OWNER_EMAIL: email,
  INITIAL_OWNER_PASSWORD: password,
  GAIA_AUTH_EMAIL_ENABLED: 'true',
  GAIA_ACCESS_MODE: 'restricted',
  TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: randomBytes(32).toString('hex'),
  PASSWORD_RESET_TOKEN_HMAC_KEY: randomBytes(32).toString('hex'),
  IDENTITY_LINK_TOKEN_HMAC_KEY: randomBytes(32).toString('hex'),
  OPENAI_LLM_PROVIDER_ENABLED: 'true',
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,

  ADAPTIVE_IDENTITY_ENABLED: 'true',
  ADAPTIVE_IDENTITY_MODEL: model,
  ADAPTIVE_IDENTITY_INTERVAL_MS: '1000',
  ADAPTIVE_IDENTITY_HOST_MODE: 'dedicated-worker',
  MEMORY_CONSOLIDATION_ENABLED: 'true',
  MEMORY_CONSOLIDATION_MODEL: model,
  MEMORY_CONSOLIDATION_HOST_MODE: 'dedicated-worker',
  MEMORY_SEARCH_SEMANTIC_MODE: 'disabled',
  OPENAI_EMBEDDINGS_PROVIDER_ENABLED: process.argv.includes('--semantic') ? 'true' : 'false',
  CONVERSATION_RECALL_SEMANTIC_MODE: process.argv.includes('--semantic') ? 'auto' : 'disabled',
  GAIA_WORKER_HEALTH_PORT: String(await freePort()),
  ...(activity && {
    DELEGATION_MODE: 'prepare',
    DELEGATION_CONTEXT_ENABLED: 'true',
    DELEGATION_PLANNING_ENABLED: 'true',
  }),
  ...(voice && {
    GPT_LIVE_DELEGATION_MODE: process.argv.includes('--responses') ? 'responses' : 'client',
    // Hosted Responses consumes the OpenAI model id, not GAIA's provider-qualified Run id.
    GPT_LIVE_RESPONSES_MODEL: process.env.GPT_LIVE_RESPONSES_MODEL || model.replace(/^openai\//, ''),
    GPT_LIVE_ENABLED: 'true',
    GPT_LIVE_CLIENT_TRANSPORT: 'websocket',
    GAIA_CONFIG_voiceMedia_backendModels: JSON.stringify({ intent: model, run: model }),
    VOICE_MEDIA_WORKER_MODE: 'supervised',
    VOICE_MEDIA_WORKER_MAX_SESSIONS: '1',
  }),
};
// Explicit provider opt-ins only. Never copy the workstation's whole environment into a fixture.
if (process.argv.includes('--webrtc')) {
  assert(activity && voice, 'Managed WebRTC requires --activity --voice.');
  for (const key of [
    'VOICE_MEDIA_LIVEKIT_API_URL',
    'VOICE_MEDIA_LIVEKIT_WEBSOCKET_URL',
    'VOICE_MEDIA_LIVEKIT_API_KEY',
    'VOICE_MEDIA_LIVEKIT_API_SECRET',
  ]) {
    assert(process.env[key]?.trim(), 'Supply ' + key + ' for the disposable LiveKit server.');
    env[key] = process.env[key];
  }
  env.GPT_LIVE_CLIENT_TRANSPORT = 'webrtc';
  env.GPT_LIVE_WEBSOCKET_FALLBACK_ENABLED = 'false';
  env.VOICE_MEDIA_LIVEKIT_CONNECTION_SOURCE = 'explicit';
}
if (activity && process.argv.includes('--google')) {
  assert(process.env.GOOGLE_AI_API_KEY, 'Supply GOOGLE_AI_API_KEY to exercise Gemini Live.');
  env.GOOGLE_LLM_PROVIDER_ENABLED = 'true';
  env.GOOGLE_AI_API_KEY = process.env.GOOGLE_AI_API_KEY;
}
if (activity && process.argv.includes('--xai')) {
  assert(process.env.XAI_API_KEY, 'Supply XAI_API_KEY to exercise Grok Voice.');
  env.XAI_LLM_PROVIDER_ENABLED = 'true';
  env.XAI_API_KEY = process.env.XAI_API_KEY;
}
if (activity && voice && process.argv.includes('--azure-live')) {
  const { AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_ENDPOINT_KEY, AZURE_GPT_LIVE_DEPLOYMENT } = process.env;
  assert(AZURE_OPENAI_ENDPOINT && AZURE_OPENAI_ENDPOINT_KEY && AZURE_GPT_LIVE_DEPLOYMENT, 'Supply the Azure Live resource and deployment.');
  Object.assign(env, { AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_ENDPOINT_KEY, AZURE_GPT_LIVE_DEPLOYMENT });
}
if (activity && process.argv.includes('--azure')) {
  const endpoint = process.env.AZURE_REALTIME_WSS_ENDPOINT;
  const key = process.env.AZURE_REALTIME_WSS_ENDPOINT_KEY;
  assert(endpoint && key, 'Supply the Azure Realtime deployment endpoint and key.');
  env.AZURE_REALTIME_WSS_ENDPOINT = endpoint;
  env.AZURE_REALTIME_WSS_ENDPOINT_KEY = key;
  if (process.env.AZURE_REALTIME_DEPLOYMENT) env.AZURE_REALTIME_DEPLOYMENT = process.env.AZURE_REALTIME_DEPLOYMENT;
}
if (activity && process.argv.includes('--vertex')) {
  const { VERTEX_PROJECT, VERTEX_LOCATION, VERTEX_REALTIME_LOCATION, GOOGLE_APPLICATION_CREDENTIALS } =
    process.env;
  assert(
    VERTEX_PROJECT && VERTEX_LOCATION && VERTEX_REALTIME_LOCATION,
    'Set the Vertex project and regions.',
  );
  assert(GOOGLE_APPLICATION_CREDENTIALS, 'Supply a Vertex application credential path.');
  env.VERTEX_SPEECH_PROVIDER_ENABLED = 'true';
  env.VERTEX_PROJECT = VERTEX_PROJECT;
  env.VERTEX_LOCATION = VERTEX_LOCATION;
  env.VERTEX_REALTIME_LOCATION = VERTEX_REALTIME_LOCATION;
  env.GOOGLE_APPLICATION_CREDENTIALS = GOOGLE_APPLICATION_CREDENTIALS;
}
const children: ChildProcess[] = [];
function launch(entry: 'startGaiaBackend' | 'startMemoryIndexingWorker') {
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      "import { initializeGaiaTelemetry } from '@gaia-framework/backend-core/instrumentation'; await initializeGaiaTelemetry();" +
        "const core = await import('@gaia-framework/backend-core'); await core." +
        entry +
        '();',
    ],
    { cwd: app, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env },
  );
  // Keep only bounded lifecycle diagnostics. Never dump provider input, credentials or journal text.
  const lifecycle = (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n')) {
      const known = [
        'Adaptive identity worker heartbeat failed',
        'Semantic memory is disabled',
        'Memory indexing worker initialization failed',
        'address already in use',
        'SQLITE_BUSY',
        'Shutting down memory indexing worker',
        'Memory indexing worker configuration',
      ];
      const label = known.find((fragment) => line.toLowerCase().includes(fragment.toLowerCase()));
      if (label) console.warn(entry, label);
    }
  };
  child.stdout?.on('data', lifecycle);
  child.stderr?.on('data', lifecycle);
  child.once('exit', (code, signal) => {
    if (code) console.error(entry + ' exited with ' + code + (signal ? ' (' + signal + ')' : ''));
  });
  children.push(child);
  return child;
}
async function hold(file: string, token: string) {
  await writeFile(
    file,
    JSON.stringify({
      GAIA_INSIGHTS_FIXTURE_API: base + '/api/v1',
      web: env.FRONTEND_BASE_URL,
      GAIA_INSIGHTS_FIXTURE_TOKEN: token,
      email,
      password,
      directory,
    }),
    { mode: 0o600, flag: 'wx' },
  );
  console.log('Ready for client verification at ' + base);
  const { access } = await import('node:fs/promises');
  while (
    await access(file).then(
      () => true,
      () => false,
    )
  )
    await sleep(2000);
}

async function exercise() {
  await copyFile(join(app, 'config.yaml'), join(directory, 'config.yaml'));
  const backend = launch('startGaiaBackend');
  // Match the compiled HTTP smoke test's cold import and startup budgets.
  const deadline = Date.now() + 240_000 + 90_000;
  while (
    !(await fetch(base + '/health/ready', { signal: AbortSignal.timeout(5000) }).catch(() => undefined))?.ok
  ) {
    assert.ok(Date.now() < deadline && backend.exitCode === null, 'Disposable API did not become ready');
    await sleep(500);
  }
  const worker = launch('startMemoryIndexingWorker');
  async function loginOwner() {
    const login = await fetch(base + '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gaia-client': 'gaia-web' },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().find((value) => value.startsWith('gaia_access='));
    assert.ok(cookie);
    return decodeURIComponent(cookie.split(';')[0].slice('gaia_access='.length));
  }
  let token = await loginOwner();
  if (activity) {
    await hold(process.env.GAIA_INSIGHTS_FIXTURE_FILE!, token);
    return;
  }
  async function write(path: string, method: string, body: object) {
    const res = await fetch(base + '/api/v1/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.ok(res.ok, path + ' returned ' + res.status);
    return res.status === 204 ? {} : res.json();
  }
  await write('memories/learning', 'PUT', { enabled: true });

  const insights = 'me/insights';
  const read = async (path: string) => {
    const response = await fetch(base + '/api/v1/' + path, { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(response.status, 200, path + ' expected success');
    return response.json();
  };
  assert.equal((await read(insights + '/preferences')).enabled, false);
  await write(insights + '/preferences', 'PATCH', {
    revision: 0,
    enabled: true,
    sources: ['memory', 'learned', 'activity', 'recall'],
    investigate: true,
  });
  await write('memories', 'POST', { memory: 'I will rehearse the observatory briefing tomorrow.' });
  const [memory] = (await read('memories')).memories;
  async function waitForCount(count: number) {
    for (let i = 0; i < 90; i++) {
      const items = (await read(insights)).items;
      if (items.length === count) return items;
      await sleep(1000);
    }
    const status = await read(insights + '/status');
    throw new Error('Insight count did not reach ' + count + ' ' + JSON.stringify(status));
  }
  const [item] = await waitForCount(1);
  assert.equal(item.kind, 'commitment');
  assert.equal(item.evidence[0].source, 'memory');
  const preview = await write(insights + '/' + item.id + '/actions/preview', 'POST', {
    action: 'draft',
    revision: item.revision,
  });
  const result = await write(insights + '/' + item.id + '/actions', 'POST', {
    previewId: preview.id,
    revision: item.revision,
  });
  assert.equal(result.status, 'completed');
  const dismissed = await write(insights + '/' + item.id + '/feedback', 'POST', {
    revision: item.revision,
    action: 'dismiss',
  });
  await waitForCount(0);
  assert.equal((await read(insights + '?history=true')).items[0].id, item.id);
  await write(insights + '/' + item.id + '/feedback', 'POST', {
    revision: dismissed.revision,
    action: 'undo',
  });
  await waitForCount(1);
  console.log('PASS • memory to inbox, preview, draft, dismissal, history and undo');
  if (process.env.GAIA_INSIGHTS_FIXTURE_FILE) {
    if (process.argv.includes('--situation')) {
      const path = insights + '/continuity';
      const current = await read(path);
      await write(path, 'POST', {
        action: 'save_goal',
        title: 'Observatory briefing',
        revision: current.revision,
        state: 'active',
        steps: [
          { label: 'Review the solar map', done: false },
          { label: 'Rehearse the briefing', done: false },
        ],
      });
    }
    await hold(process.env.GAIA_INSIGHTS_FIXTURE_FILE, token);
    // Native and multi-device sessions can outlive the initial access token.
    // Use a fresh owner session to check evidence withdrawal at teardown.
    token = await loginOwner();
  }
  await write('memories/' + (memory.id ?? memory.memory?.id), 'DELETE', {});
  assert.equal(
    (await read(insights)).items.some((it: { id: string }) => it.id === item.id),
    false,
  );
  console.log('PASS • deleted evidence no longer rendered');
  worker.kill();
}

try {
  await exercise();
} finally {
  for (const child of children) if (child.exitCode === null) child.kill();
  await sleep(1500);
  await rm(directory, { force: true, recursive: true, maxRetries: 3 });
}
