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
const directory = await mkdtemp(join(tmpdir(), 'gaia-identity-acceptance-'));
async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>((done) => server.close(() => done()));
  return address.port;
}
const port = await freePort();
const base = 'http://127.0.0.1:' + port;
const email = 'adaptive-test@example.invalid';
const password = 'Gaia-1!' + randomBytes(24).toString('hex');
const model = process.env.GAIA_MEMORY_ACCEPTANCE_MODEL ?? 'openai/gpt-5.4-mini';
const voice = process.argv.includes('--voice');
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
  FRONTEND_BASE_URL: base,
  ALLOWED_ORIGINS: base,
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
  MEMORY_SEMANTIC_MODE: 'disabled',
  GAIA_WORKER_HEALTH_PORT: String(await freePort()),
  ...(voice && {
    GPT_LIVE_ENABLED: 'true',
    GPT_LIVE_CLIENT_TRANSPORT: 'websocket',
    GAIA_CONFIG_voiceMedia_backendModels: JSON.stringify({ intent: model, run: model }),
    VOICE_MEDIA_WORKER_MODE: 'supervised',
    VOICE_MEDIA_WORKER_MAX_SESSIONS: '1',
  }),
};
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
try {
  await copyFile(join(app, 'config.yaml'), join(directory, 'config.yaml'));
  const backend = launch('startGaiaBackend');
  const deadline = Date.now() + 120000;
  while (!(await fetch(base + '/health/ready').catch(() => undefined))?.ok) {
    assert.ok(Date.now() < deadline && backend.exitCode === null, 'Disposable API did not become ready');
    await sleep(500);
  }
  let worker = launch('startMemoryIndexingWorker');
  const login = await fetch(base + '/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-gaia-client': 'gaia-web' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().find((value) => value.startsWith('gaia_access='));
  assert.ok(cookie);
  const token = decodeURIComponent(cookie.split(';')[0].slice('gaia_access='.length));
  async function write(path: string, method: string, body: object) {
    const res = await fetch(base + '/api/v1/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.ok(res.ok, path + ' returned ' + res.status);
    return res.json();
  }
  await write('memories/learning', 'PUT', { enabled: true });
  const atlas = await write('assistants', 'POST', {
    name: 'Atlas',
    description: 'Local identity acceptance',
    model,
    instructions: 'You are Atlas.',
  });
  const state = join(directory, 'fixture.json');
  await writeFile(
    state,
    JSON.stringify({ api: base + '/api/v1', model, directory, token, assistants: { web: atlas.id } }),
    { mode: 0o600 },
  );
  if (process.argv.includes('--continuity')) {
    const stateOfWorker = async () => {
      const response = await fetch(base + '/api/v1/me/identity', {
        headers: { Authorization: 'Bearer ' + token },
      });
      assert.equal(response.status, 200);
      return (await response.json()).worker;
    };
    async function waitForStatus(expected: string) {
      const deadline = Date.now() + 90_000;
      let last;
      while (Date.now() < deadline) {
        const observation = await stateOfWorker();
        last = observation;
        if (observation.status === expected) return observation;
        await sleep(500);
      }
      throw new Error(
        'Expected reflection worker to become ' + expected + ', last observation ' + JSON.stringify(last),
      );
    }
    await waitForStatus('running');
    const stopped = once(worker, 'exit');
    worker.kill();
    await stopped;
    await write('me/identity', 'PUT', { mode: 'learn', revision: 0 });
    const chat = await write('conversations', 'POST', { title: 'Stopped worker acceptance', model });
    await write('runs', 'POST', {
      conversationId: chat.id,
      model,
      content: [{ type: 'text', text: 'During the train ride we chose a softer tone and it worked well.' }],
      tools: [],
    });
    const stale = await waitForStatus('stale');
    assert.ok(
      stale.lastSeenAt && stale.oldestPendingAgeMs > 0,
      'Report pending evidence while the worker is offline.',
    );
    worker = launch('startMemoryIndexingWorker');
    await waitForStatus('running');
    const deadline = Date.now() + 90_000;
    while ((await stateOfWorker()).oldestPendingAgeMs !== null) {
      assert.ok(Date.now() < deadline, 'Restarted worker did not drain admitted work.');
      await sleep(750);
    }
    console.log('PASS: dedicated worker stopped, aged outstanding work, recovered and drained the queue.');
  }
  const checker = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      fileURLToPath(
        new URL(
          voice ? './AdaptiveIdentityVoice.acceptance.ts' : './AdaptiveIdentity.acceptance.ts',
          import.meta.url,
        ),
      ),
    ],
    {
      cwd: app,
      env: {
        ...env,
        GAIA_IDENTITY_LOCAL_FIXTURE: state,
        GAIA_TEST_IDENTITY_CONTINUITY: String(process.argv.includes('--continuity') || process.argv.includes('--tendencies')),
        GAIA_TEST_ONLY_TENDENCIES: String(process.argv.includes('--tendencies')),
        GAIA_IDENTITY_VOICE_ARTIFACTS: process.env.GAIA_IDENTITY_VOICE_ARTIFACTS,
      },
      stdio: 'inherit',
      windowsHide: true,
    },
  );
  children.push(checker);
  const [code] = await once(checker, 'exit');
  assert.equal(code, 0, 'Dedicated worker live acceptance failed');
} finally {
  for (const child of children.reverse()) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const ended = once(child, 'exit');
    child.kill();
    await ended;
  }
  if (
    dirname(resolve(directory)) === resolve(tmpdir()) &&
    basename(directory).startsWith('gaia-identity-acceptance-')
  ) {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}
