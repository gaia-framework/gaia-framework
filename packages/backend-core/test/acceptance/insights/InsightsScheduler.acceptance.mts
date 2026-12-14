// Run with the built backend and Docker. Both databases belong to this run only.
// node --import tsx test/acceptance/insights/InsightsScheduler.acceptance.mts
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import createKnex, { type Knex } from 'knex';
import { createAcceptanceAuthEnvironment } from '../approvals/support/acceptanceAuthEnvironment.js';
import { startAutonomousSoakInfrastructure } from '../runs/AutonomousSoakInfrastructure.js';

const app = fileURLToPath(new URL('../../../../../apps/backend/', import.meta.url));
const email = 'insights-scheduler@example.invalid';
const password = 'Gaia-1!' + randomBytes(24).toString('hex');
const root = '/me/insights';
const children: ChildProcess[] = [];

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>((done) => server.close(() => done()));
  return String(address.port);
}

async function launch(env: NodeJS.ProcessEnv, role: 'startGaiaBackend' | 'startSchedulerWorker') {
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      "import { initializeGaiaTelemetry } from '@gaia-framework/backend-core/instrumentation';" +
        "await initializeGaiaTelemetry(); const core = await import('@gaia-framework/backend-core');" +
        'await core.' +
        role +
        '();',
    ],
    {
      cwd: app,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...env, GAIA_WORKER_HEALTH_PORT: await freePort() },
    },
  );
  children.push(child);
  // Log only recognized diagnostic labels, never process output or request data.
  const lifecycle = (chunk: Buffer) => {
    const labels = [
      '[Insights] Reconciliation failed',
      'ECONNREFUSED',
      'EADDRINUSE',
      'migration failed',
      'initialization failed',
      'configuration validation failed',
    ];
    for (const label of labels) if (chunk.includes(label)) console.warn(role, label);
  };
  child.stdout?.on('data', lifecycle);
  child.stderr?.on('data', lifecycle);
  return child;
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
}

async function waitFor(label: string, test: () => Promise<boolean>, watch: ChildProcess[]) {
  const deadline = Date.now() + 90_000;
  for (;;) {
    assert.ok(
      watch.every((child) => child.exitCode === null && child.signalCode === null),
      'Unexpected exit during ' + label,
    );
    if (await test()) return;
    assert.ok(Date.now() < deadline, 'Timed out during ' + label);
    await delay(500);
  }
}

async function login(base: string) {
  const auth = await fetch(base + '/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-gaia-client': 'gaia-web' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(auth.status, 200);
  const cookie = auth.headers.getSetCookie().find((value) => value.startsWith('gaia_access='));
  assert.ok(cookie);
  const token = decodeURIComponent(cookie.split(';')[0].slice('gaia_access='.length));
  return async (path: string, body?: object, method = body ? 'POST' : 'GET') => {
    const response = await fetch(base + '/api/v1' + path, {
      method,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      body: body && JSON.stringify(body),
    });
    assert.ok(response.ok, method + ' ' + path + ' returned ' + response.status);
    return response.status === 204 ? {} : response.json();
  };
}

async function concurrentReads(api: Awaited<ReturnType<typeof login>>, itemId: string) {
  // Use an isolated database and a future message so no real reminder can fire.
  const task = await api('/tasks', {
    executionMode: 'message',
    conversationRoutingPolicy: 'dedicated_conversation',
    deliveryChannels: ['conversation'],
    schedule: { dueAt: new Date(Date.now() + 3600000).toISOString(), timezone: 'UTC' },
    payload: { kind: 'message', content: [{ type: 'text', text: 'Concurrent scheduler test' }] },
  });
  assert.ok(task.id);
  try {
    for (let i = 0; i < 8; i++) {
      const operation = i % 2 === 0 ? 'pause' : 'resume';
      const [tasks, watchers, batch, quiet, detail] = await Promise.all([
        api('/tasks'),
        api('/watchers'),
        api(root + '/catch-up'),
        api(root + '/quiet', { preview: { dailyLimit: 0 } }),
        api(root + '/' + itemId),
        api('/tasks/' + task.id + '/' + operation, {}),
      ]);
      assert.ok(tasks.some((t: { id: string }) => t.id === task.id));
      assert.ok(Array.isArray(watchers.watchers));
      assert.ok(batch.items.length <= 1);
      assert.equal(quiet.preview.eligible, 0);
      assert.equal(detail.id, itemId);
      await delay(350);
    }
    console.log('PASS • task changes, Watcher lists and concurrent review reads during scheduler recovery');
  } finally {
    await api('/tasks/' + task.id, undefined, 'DELETE');
  }
}

async function exercise(base: string, env: NodeJS.ProcessEnv, db: Knex) {
  const backend = await launch(env, 'startGaiaBackend');
  await waitFor('API startup', async () => !!(await fetch(base + '/health/ready').catch(() => null))?.ok, [
    backend,
  ]);
  const api = await login(base);
  const status = () => api(root + '/status');
  assert.equal((await status()).running, false);
  const { id: userId } = await db('users').where({ email }).first('id');
  assert.ok(userId);
  const account = { userId };
  const rows = () => db('insight_items').where(account).pluck('id');
  await api(root + '/preferences', { revision: 0, enabled: true, sources: ['memory'] }, 'PATCH');
  await api('/memories', { memory: 'I will rehearse the observatory briefing tomorrow.' });
  await delay(2500);
  assert.deepEqual(await rows(), []);
  assert.equal((await status()).running, false);
  console.log('PASS • API alone leaves pending work for the dedicated scheduler');

  const start = () => launch({ ...env, DATABASE_MIGRATIONS_MODE: 'validate' }, 'startSchedulerWorker');
  const worker = await start();
  await waitFor('first item', async () => (await status()).running && (await rows()).length === 1, [
    worker,
    backend,
  ]);
  const [item] = (await api(root)).items;
  assert.equal(item.kind, 'commitment');
  assert.ok(item.actions.includes('allow_checklist_refresh'));
  await stop(worker);
  console.log('PASS • dedicated scheduler reconciled one memory on PostgreSQL and Redis');

  const first = await api(root + '/catch-up');
  assert.equal(first.items.length, 1);
  const review = () => api(root + '/catch-up/acknowledge', { checkpoint: first.checkpoint });
  const results = await Promise.allSettled([review(), review()]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const loser = results.find((r) => r.status === 'rejected');
  assert.match(String(loser?.reason), /409/);
  assert.equal((await api(root + '/catch-up')).items.length, 0);
  assert.equal((await api(root + '/' + item.id)).read, item.read);
  console.log('PASS • PostgreSQL concurrent review, one winner and unchanged inbox');

  const actions = root + '/' + item.id + '/actions';
  const { revision } = item;
  const preview = await api(actions + '/preview', { revision, action: 'allow_checklist_refresh' });
  assert.equal((await api(actions, { previewId: preview.id, revision })).status, 'granted');
  await api('/memories', { memory: 'I will submit the garden invoice tomorrow.' });
  // Advance only the dedicated test database's timestamps to simulate a missed heartbeat and abandoned lease.
  const now = Date.now();
  await db('insight_health')
    .where({ name: 'scheduler' })
    .update({ heartbeat: now - 130_000 });
  await db('insight_accounts')
    .where(account)
    .update({ due: now - 90_000, lease: randomUUID(), leaseUntil: now + 120_000 });
  const stale = await status();
  assert.equal(stale.running, false);
  assert.ok(stale.oldestDueSeconds >= 90);

  const workers = await Promise.all([start(), start()]);
  await waitFor('new heartbeat', async () => (await status()).running, workers);
  await delay(2500);
  assert.deepEqual(await rows(), [item.id]);
  const receipts = () =>
    db('insight_initiative_receipts')
      .where({ userId, itemId: item.id, action: 'refresh_checklist' })
      .pluck('id');
  assert.deepEqual(await receipts(), []);
  await db('insight_accounts')
    .where(account)
    .update({ leaseUntil: Date.now() - 1 });
  await Promise.all([
    concurrentReads(api, item.id),
    waitFor(
      'expired lease recovery',
      async () => (await rows()).length === 2 && (await receipts()).length === 1,
      workers,
    ),
  ]);
  await delay(3000);
  assert.equal((await api(root)).items.length, 2);
  assert.equal((await receipts()).length, 1);
  const detail = await api(root + '/' + item.id);
  assert.ok(detail.actions.includes('review_checklist'));
  assert.equal(detail.revision, revision);
  const next = await api(root + '/catch-up');
  assert.equal(next.items.length, 1);
  assert.notEqual(next.items[0].id, item.id);
  assert.ok(next.lastVisitAt);
  // The workers are still polling. Sample the recovered queue after a sweep
  // instead of assuming the preceding requests ended exactly on a timer tick.
  await waitFor(
    'scheduler to clear the overdue queue',
    async () => {
      const health = await status();
      return health.running && health.oldestDueSeconds === 0;
    },
    workers,
  );
  assert.equal((await receipts()).length, 1);
  console.log(
    'PASS • stale heartbeat, safe lease recovery, two replacement workers and exactly one private preparation',
  );
}

async function run(directory: string) {
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  await copyFile(join(app, 'config.yaml'), join(directory, 'config.yaml'));
  const resources = await startAutonomousSoakInfrastructure();
  const pg = resources.environment;
  const db = createKnex({
    client: 'pg',
    connection: {
      host: '127.0.0.1',
      port: resources.evidence.postgresPort,
      user: pg.POSTGRES_USER,
      password: pg.POSTGRES_PASSWORD,
      database: resources.evidence.database,
    },
  });
  try {
    assert.match(pg.REDIS_URL, /^redis:\/\/127\.0\.0\.1:\d+$/);
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      TEMP: directory,
      TMP: directory,
      TMPDIR: directory,
      HOME: directory,
      USERPROFILE: directory,
      ...createAcceptanceAuthEnvironment('insights-scheduler-acceptance'),
      ...resources.environment,
      GAIA_FRAMEWORK_CONFIG_DIR: directory,
      NODE_ENV: 'development',
      GAIA_ENV: 'development',
      PORT: port,
      HOST: '127.0.0.1',
      API_BASE_URL: base,
      PUBLIC_API_BASE_URL: base + '/api/v1',
      FRONTEND_BASE_URL: base,
      ALLOWED_ORIGINS: base,
      USE_HTTPS: 'false',
      PROACTIVE_INTELLIGENCE_ENABLED: 'true',
      PROACTIVE_INTELLIGENCE_SHADOW: 'false',
      PROACTIVE_INTELLIGENCE_ACTIONS_ENABLED: 'true',
      PROACTIVE_INTELLIGENCE_RECONCILE_INTERVAL_MS: '1500',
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
      MEMORY_SEMANTIC_MODE: 'disabled',
      TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
      EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: randomBytes(32).toString('hex'),
      PASSWORD_RESET_TOKEN_HMAC_KEY: randomBytes(32).toString('hex'),
      IDENTITY_LINK_TOKEN_HMAC_KEY: randomBytes(32).toString('hex'),
    };
    await exercise(base, env, db);
  } finally {
    await Promise.allSettled(children.map(stop));
    await db.destroy();
    await resources.stop();
  }
}

const directory = await mkdtemp(join(tmpdir(), 'gaia-insights-scheduler-'));
try {
  await run(directory);
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 3 });
}
