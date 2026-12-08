import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, mkdtempSync, openSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';
import { createAcceptanceAuthEnvironment } from '../approvals/support/acceptanceAuthEnvironment.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const framework = path.resolve(here, '../../../../..');
const folder = mkdtempSync(path.join(tmpdir(), 'gaia-workflow-native-matrix-'));
const port = Number(process.env.GAIA_WORKFLOW_MATRIX_PORT ?? '46211');
const origin = 'http://localhost:' + port;
const email = 'workflow-matrix@local.example';
const password = 'Qa-' + randomBytes(24).toString('hex');
const secret = randomBytes(32).toString('hex');
const hostKeys = new Set([
  'path',
  'systemroot',
  'windir',
  'comspec',
  'pathext',
  'temp',
  'tmp',
  'tmpdir',
  'home',
  'userprofile',
  'localappdata',
  'appdata',
  'programdata',
  'programfiles',
  'programfiles(x86)',
  'number_of_processors',
]);
const hostEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => hostKeys.has(name.toLowerCase())),
);
const common = {
  ...createAcceptanceAuthEnvironment(origin),
  HOST: '127.0.0.1',
  PORT: String(port),
  API_BASE_URL: origin,
  PUBLIC_API_BASE_URL: origin + '/api/v1',
  FRONTEND_BASE_URL: origin,
  ALLOWED_ORIGINS: origin,
  FRONTEND_ALLOWED_URLS: origin,
  AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY: origin,
  INITIAL_OWNER_EMAIL: email,
  INITIAL_OWNER_PASSWORD: password,
  GAIA_AUTH_EMAIL_ENABLED: 'true',
  GAIA_ACCESS_MODE: 'restricted',
  PASSWORD_RESET_TOKEN_HMAC_KEY: secret,
  EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: secret,
  IDENTITY_LINK_TOKEN_HMAC_KEY: secret,
  INTEGRATION_OAUTH_TOKEN_ENCRYPTION_KEY: secret,
  TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: secret,
  GAIA_ENV: 'development',
  NODE_ENV: 'development',
  USE_HTTPS: 'false',
  GAIA_FRAMEWORK_CONFIG_DIR: path.join(framework, 'apps/backend'),
  WEBAUTHN_RP_ID: 'localhost',
  WEBAUTHN_METADATA_ENABLED: 'false',
  TSX_TSCONFIG_PATH: path.join(framework, 'packages/backend-core/tsconfig.json'),
  GAIA_WORKFLOW_MATRIX_BACKEND_ENTRY: process.env.GAIA_WORKFLOW_MATRIX_BACKEND_ENTRY,
  EMAIL_ENABLED: 'false',
  GAIA_AUTH_AZURE_ENABLED: 'false',
  GAIA_AUTH_APPLE_ENABLED: 'false',
  ENABLE_KNOWLEDGE_GRAPH: 'false',
  CODE_REVIEW_ENABLED: 'false',
  OTEL_ENABLED: 'false',
  OTEL_SDK_DISABLED: 'true',
  RUNTIME_EXECUTOR_ENABLED: 'false',
  WORKSPACE_EXECUTOR_ENABLED: 'false',
  GPT_LIVE_ENABLED: 'false',
  AWS_EC2_METADATA_DISABLED: 'true',
  LOG_LEVEL: 'warn',
  WORKFLOWS_POLL_INTERVAL_MS: '300',
  WORKFLOWS_ENABLED: 'true',
  WORKFLOWS_TEMPORAL_SELF_HOSTED_ENABLED: 'false',
  WORKFLOWS_TEMPORAL_CLOUD_ENABLED: 'false',
  REDIS_ENABLED: 'true',
  REDIS_PASSWORD: '',
  REDIS_MODE: 'standalone',
  REDIS_URL: process.env.GAIA_WORKFLOW_MATRIX_REDIS_URL,
  BLOB_STORAGE_ENABLED: 'false',
  BLOB_STORAGE_DELIVERY_SIGNING_KEY: secret,
  POSTGRES_DATABASE_SSL_CA_CERT_PATH: '',
  OPENAI_LLM_PROVIDER_ENABLED: 'true',
  OPENAI_API_KEY: 'gaia-local-fixture-no-provider-calls',
  DEFAULT_MODEL: 'openai/gpt-5.4',
  GAIA_WORKFLOW_TEST_API: origin + '/api/v1/',
  GAIA_WORKFLOW_TEST_ORIGIN: origin,
  GAIA_WORKFLOW_TEST_EMAIL: email,
  GAIA_WORKFLOW_TEST_PASSWORD: password,
  GAIA_WORKFLOW_TEST_PROFILES: 'native',
};
const processes = new Set<ChildProcess>();

async function milestone(test: ChildProcess, done: Promise<unknown>, expected: string) {
  const message = await Promise.race([
    once(test, 'message'),
    done.then(() => {
      throw new Error('Acceptance exited before ' + expected);
    }),
  ]);
  assert.equal(message[0], expected);
}

function isolatedUrl(raw: string | undefined, name: string) {
  assert.ok(raw, 'Provide an isolated local ' + name + ' URL');

  const url = new URL(raw);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), name + ' must use a loopback address');
  return url;
}

function spawnHost(role: string, env: NodeJS.ProcessEnv, label: string) {
  const log = openSync(path.join(folder, label + '.log'), 'a');
  const child = fork(path.join(here, 'native-host.fixture.ts'), [role], {
    cwd: path.join(framework, 'apps/backend'),
    execArgv:
      label === 'redis-memory-api'
        ? ['--import', 'tsx', '--import', pathToFileURL(path.join(here, 'native-temporal-absent.fixture.ts')).href]
        : ['--import', 'tsx'],
    windowsHide: true,
    env: { ...hostEnvironment, ...common, ...env },
    stdio: ['ignore', log, log, 'ipc'],
  });
  closeSync(log);
  processes.add(child);
  child.once('exit', () => processes.delete(child));
  return child;
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const ended = once(child, 'exit');
  child.kill('SIGKILL');
  await ended;
}

async function healthy(url: string, child: ChildProcess) {
  const deadline = Date.now() + 420_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error('Process exited before readiness. Logs: ' + folder);
    const ok = await fetch(url, { signal: AbortSignal.timeout(2000) })
      .then((r) => r.ok)
      .catch(() => false);
    if (ok) return;
    await delay(400);
  }
  throw new Error('Readiness timeout at ' + url + ' (logs ' + folder + ')');
}

async function runDeployment(name: string, env: NodeJS.ProcessEnv, dedicated: boolean) {
  const config = {
    ...env,
    GAIA_INSTANCE_ID: 'wf-' + name + '-api',
    GAIA_PROCESS_ROLE: env.GAIA_DEPLOYMENT_MODE === 'distributed' ? 'api' : 'combined',
  };
  const api = spawnHost('api', config, name + '-api');
  const workerPort = port + 1;
  let worker: ChildProcess | undefined;
  const startWorker = async (label: string) => {
    worker = spawnHost(
      'worker',
      {
        ...config,
        GAIA_PROCESS_ROLE: env.GAIA_DEPLOYMENT_MODE === 'distributed' ? 'worker' : 'combined',
        GAIA_INSTANCE_ID: 'wf-' + name + '-' + label,
        GAIA_WORKER_ROLES: 'scheduler',
        GAIA_WORKER_HEALTH_PORT: String(workerPort),
        DATABASE_MIGRATIONS_MODE: 'validate',
      },
      name + '-' + label,
    );
    await healthy('http://localhost:' + workerPort + '/health/ready', worker);
  };

  try {
    await healthy(origin + '/health/ready', api);
    if (dedicated) await startWorker('worker-a');
    const test = fork(path.join(here, 'http.acceptance.ts'), [], {
      execArgv: ['--import', 'tsx'],
      cwd: framework,
      windowsHide: true,
      env: { ...hostEnvironment, ...common, GAIA_WORKFLOW_TEST_REPLACE_WORKER: dedicated ? 'offline-command' : '0' },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    processes.add(test);
    const done = once(test, 'exit');
    if (dedicated) {
      await milestone(test, done, 'workflow-decision-durable');
      await stop(worker!);
      const queued = milestone(test, done, 'workflow-decision-queued');
      test.send('workflow-worker-offline');
      await queued;
      await startWorker('replacement');
      test.send('workflow-worker-replaced');
    }
    const [code] = await done;
    processes.delete(test);
    assert.equal(code, 0, name + ' HTTP acceptance failed');
    console.log(name + ' passed' + (dedicated ? ' with worker replacement' : ' with an inline worker'));
  } finally {
    if (worker) await stop(worker);
    await stop(api);
  }
}

async function main() {
  if (process.env.GAIA_WORKFLOW_MATRIX_ISOLATED !== '1')
    throw new Error('Supply disposable dedicated Redis and PostgreSQL, then set GAIA_WORKFLOW_MATRIX_ISOLATED=1');
  isolatedUrl(common.REDIS_URL, 'Redis');
  const stages = (process.env.GAIA_WORKFLOW_MATRIX_STAGES ?? 'redis-memory,redis-bullmq,distributed').split(',');
  console.log('Workflow deployment logs: ' + folder);

  for (const name of stages) {
    if (name === 'redis-memory' || name === 'redis-bullmq') {
      await runDeployment(
        name,
        {
          GAIA_DEPLOYMENT_MODE: 'standalone',
          QUEUE_PROVIDER: name === 'redis-memory' ? 'memory' : 'bullmq',
          DATABASE_TYPE: 'sqlite',
          SQLITE_FILENAME: path.join(folder, name + '.sqlite'),
          DATABASE_MIGRATIONS_MODE: 'auto',
        },
        name === 'redis-bullmq',
      );
      continue;
    }
    assert.equal(name, 'distributed');

    const postgres = isolatedUrl(process.env.GAIA_WORKFLOW_MATRIX_POSTGRES_URL, 'PostgreSQL');
    const dbName = 'gaia_wf_matrix_' + randomUUID().replaceAll('-', '');
    const admin = new pg.Client({ connectionString: postgres.href });
    await admin.connect();

    try {
      await admin.query('CREATE DATABASE ' + dbName);
      const env = {
        GAIA_DEPLOYMENT_MODE: 'distributed',
        QUEUE_PROVIDER: 'bullmq',
        DATABASE_TYPE: 'pg',
        DATABASE_MIGRATIONS_MODE: 'validate',
        POSTGRES_DATABASE_URL: postgres.hostname,
        POSTGRES_PORT: postgres.port,
        POSTGRES_USER: decodeURIComponent(postgres.username),
        POSTGRES_PASSWORD: decodeURIComponent(postgres.password),
        POSTGRES_DATABASE_NAME: dbName,
        POSTGRES_DATABASE_SSL_ENABLED: 'false',
        GAIA_ROUTING_PROVIDER: 'redis',
        GAIA_RATE_LIMIT_PROVIDER: 'redis',
        USER_EVENTS_DELIVERY_MODE: 'durable',
        RUNS_IN_MEMORY_FAIL_INTERRUPTED_ON_STARTUP_ENABLED: 'false',
        MAINTENANCE_HOST_MODE: 'dedicated-worker',
        EMBEDDING_INDEXING_HOST_MODE: 'dedicated-worker',
        MEMORY_INDEXING_HOST_MODE: 'dedicated-worker',
        CONVERSATION_RECALL_INDEXING_HOST_MODE: 'dedicated-worker',
        CODE_REVIEW_WORKER_HOST_MODE: 'dedicated-worker',
      };
      const migrate = spawnHost(
        'migrate',
        { ...env, GAIA_PROCESS_ROLE: 'worker', DATABASE_MIGRATIONS_MODE: 'auto' },
        'distributed-migrate',
      );
      const [code] = await once(migrate, 'exit');
      assert.equal(code, 0, 'Migration failed. Logs: ' + folder);
      await runDeployment(name, env, true);
      await admin.query('DROP DATABASE ' + dbName);
    } finally {
      await admin.end();
    }
  }
}
try {
  await main();
} finally {
  await Promise.all([...processes].map(stop));
}
