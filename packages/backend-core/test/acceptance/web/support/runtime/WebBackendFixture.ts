import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAcceptanceAuthEnvironment } from '../../../approvals/support/acceptanceAuthEnvironment.ts';
import { isWebAcceptanceAdmissionRejection, isWebAcceptanceRequestLimitRejection,
  type WebAcceptanceAdmissionRejection, type WebAcceptanceRequestLimitRejection } from '../budget/WebAcceptanceAdmission.ts';
import { readWebQualityAuditVerifier, webQualityEventsTimeout } from '../quality/WebQualityControlPolicy.ts';
import { createWebFixtureSession } from './WebFixtureSession.ts';
import { flushWebFixtureModelTraces } from '../tracing/WebAcceptanceTraceClient.ts';

export interface WebAcceptanceOptions {
  readonly additionalProviders?: readonly ('anthropic' | 'google')[];
  readonly failTavilyExtractionUrl?: string;
  readonly port?: number;
  readonly clientAcceptance?: boolean;
  readonly existingFixture?: { readonly directory: string; readonly email: string; readonly password: string };
}

interface WebFixtureRuntimeSettings {
  maxToolCallIterations: number;
  maxWebProviderCalls: number | null;
  maxWebEstimatedCostUsd: number | null;
}

/** This changes only the disposable backend's startup wait, never Run or provider deadlines. */
export function readWebFixtureStartupTimeout(environment: Readonly<Record<string, string | undefined>> = process.env): number {
  const value = environment.GAIA_WEB_ACCEPTANCE_STARTUP_TIMEOUT_MS;

  if (value === undefined) return 180_000;

  assert(/^[1-9]\d*$/u.test(value), 'Invalid web acceptance startup timeout');

  const timeoutMs = Number(value);

  assert(Number.isSafeInteger(timeoutMs) && timeoutMs >= 180_000 && timeoutMs <= 600_000, 'Invalid web acceptance startup timeout');

  return timeoutMs;
}

export async function startWebBackendFixture(options: WebAcceptanceOptions = {}) {
  const startupTimeoutMs = readWebFixtureStartupTimeout();

  assert(process.env.GAIA_WEB_LIVE_ACCEPTANCE === '1', 'Explicit live web acceptance opt-in required');

  const root = fileURLToPath(new URL('../../../../../../../', import.meta.url));
  const ledger = join(root, 'artifacts/web-acceptance');
  const directory = options.existingFixture ? await realpath(options.existingFixture.directory)
    : await mkdtemp(join(tmpdir(), 'gaia-web-acceptance-'));

  assert.equal(dirname(directory), await realpath(tmpdir()));
  assert(directory.split(/[\\/]/).at(-1)?.startsWith('gaia-web-acceptance-'));

  let child: ChildProcess | undefined;
  let runtimeSettings: WebFixtureRuntimeSettings | undefined;

  async function close(): Promise<void> {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>(done => child!.once('exit', () => done()));
      const timer = setTimeout(() => child?.kill(), 10_000);

      if (child.connected) child.send({ type: 'shutdown' });
      else child.kill();

      try { await exited; } finally { clearTimeout(timer); }
    }

    const owned = resolve(directory);

    assert.equal(dirname(owned), resolve(tmpdir()));
    assert(owned.split(/[\\/]/).at(-1)?.startsWith('gaia-web-acceptance-'));

    if (!options.existingFixture) await rm(owned, { recursive: true, force: true });
  }

  try {
    const port = options.port ?? await freePort();

    assert(Number.isInteger(port) && port >= 1024 && port <= 65535, 'Use an unprivileged local acceptance port');

    const base = `http://127.0.0.1:${port}`;
    const frontendOrigin = process.env.GAIA_WEB_ACCEPTANCE_FRONTEND_ORIGIN ?? base;
    const frontend = new URL(frontendOrigin);

    assert(frontend.protocol === 'http:' && frontend.hostname === '127.0.0.1' && frontend.origin === frontendOrigin, 'Use a dedicated local frontend origin');

    const template = await readFile(join(root, 'apps/backend/config.yaml'), 'utf8');
    const env = fixtureEnvironment(template, root, directory, base, frontendOrigin, ledger);

    if (options.existingFixture) {
      assert(/^web-[a-f0-9]{48}@example\.test$/.test(options.existingFixture.email), 'Resume only a generated acceptance owner');
      assert.equal(options.existingFixture.password, `Fixture-${options.existingFixture.email.slice(4, 52)}!`);
      env.INITIAL_OWNER_EMAIL = options.existingFixture.email;
      env.INITIAL_OWNER_PASSWORD = options.existingFixture.password;
    }

    if (options.clientAcceptance) {
      // Only this disposable owner/database receives native login and bot provisioning.
      env.AUTH_CLIENT_MOBILE_ENABLED = 'true';
      env.AUTH_CLIENT_MOBILE_ANDROID_PACKAGE_NAMES = 'com.gaiaframework.gaia,com.gaiaframework.gaia.debug';
      env.AUTH_ASSURANCE_ADMIN_CREDENTIAL_MANAGEMENT_REQUIRED_LEVEL = 'elevated';
    }

    for (const provider of options.additionalProviders ?? []) {
      const credential = provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'GOOGLE_AI_API_KEY';

      assert(process.env[credential]?.trim(), `Explicit ${provider} acceptance credential required`);
      env[credential] = process.env[credential]!.trim();
      env[`${provider.toUpperCase()}_LLM_PROVIDER_ENABLED`] = 'true';
    }

    if (options.failTavilyExtractionUrl) {
      assert.equal(options.failTavilyExtractionUrl, 'https://example.com/');
      env.GAIA_WEB_ACCEPTANCE_FAIL_TAVILY_URL = options.failTavilyExtractionUrl;
    }

    await writeFile(join(directory, 'config.yaml'), template);
    child = spawn(process.execPath, [fileURLToPath(new URL('./WebBackendWorker.ts', import.meta.url))], {
      cwd: directory, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });

    let logs = '';
    const admissionRejections: WebAcceptanceAdmissionRejection[] = [];
    const requestLimitRejections: WebAcceptanceRequestLimitRejection[] = [];

    child.on('message', message => {
      if (isWebAcceptanceAdmissionRejection(message)) admissionRejections.push({ ...message });
      if (isWebAcceptanceRequestLimitRejection(message)) requestLimitRejections.push({ ...message });
    });

    for (const output of [child.stdout, child.stderr]) output?.on('data', data => {
      let safe = String(data);

      for (const [name, value] of Object.entries(env)) {
        if (/KEY|TOKEN|SECRET|PASSWORD/.test(name) && value.length > 8) safe = safe.replaceAll(value, '[redacted]');
      }

      logs = (logs + safe).slice(-6000);
    });

    await new Promise<void>((done, reject) => {
      const timer = setTimeout(() => reject(new Error(`Web acceptance startup deadline (${startupTimeoutMs} ms): ${logs}`)), startupTimeoutMs);

      child!.once('message', message => {
        clearTimeout(timer);

        try {
          runtimeSettings = readFixtureRuntimeSettings(message);
          done();
        } catch (error) {
          reject(error);
        }
      });
      child!.once('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      child!.once('exit', () => {
        clearTimeout(timer);
        reject(new Error(`Web acceptance exited before startup: ${logs}`));
      });
    });

    const session = await createWebFixtureSession(base, frontendOrigin,
      { email: env.INITIAL_OWNER_EMAIL, password: env.INITIAL_OWNER_PASSWORD });

    return {
      base, directory, ledger, close, startupTimeoutMs, runtimeSettings: runtimeSettings!,
      diagnostics: () => logs,
      admissionRejections: () => admissionRejections.slice(),
      requestLimitRejections: () => requestLimitRejections.slice(),
      flushModelTraces: () => flushWebFixtureModelTraces(child!),
      browserLogin: { base, email: env.INITIAL_OWNER_EMAIL, password: env.INITIAL_OWNER_PASSWORD },
      async request(route: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
        assert(route.startsWith('/') && !route.startsWith('//'));

        const response = await session(route, {
          method, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60_000),
        });

        return { status: response.status, value: await response.json() as unknown };
      },
      async events(runId: string, timeoutMs = 150_000) {
        const response = await session(`/runs/${encodeURIComponent(runId)}/events`,
          { signal: AbortSignal.timeout(webQualityEventsTimeout(timeoutMs)) });

        assert.equal(response.status, 200);

        return response.text();
      },
      async firecrawlSmoke(): Promise<{ url: string; characters: number }> {
        return new Promise((done, reject) => {
          const timer = setTimeout(() => {
            child?.off('message', receive);
            reject(new Error('Firecrawl smoke IPC deadline'));
          }, 60_000);
          const receive = (message: unknown) => {
            if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'firecrawl_smoke_result') return;

            clearTimeout(timer);
            child?.off('message', receive);

            if ('ok' in message && message.ok === true && 'url' in message && typeof message.url === 'string'
              && 'characters' in message && typeof message.characters === 'number') done({ url: message.url, characters: message.characters });
            else reject(new Error('Firecrawl smoke extraction failed'));
          };

          child!.on('message', receive);
          child!.send({ type: 'firecrawl_smoke' }, error => {
            if (!error) return;

            clearTimeout(timer);
            child?.off('message', receive);
            reject(error);
          });
        });
      },
    };
  } catch (error) {
    await close();

    throw error;
  }
}

export function readFixtureRuntimeSettings(message: unknown): WebFixtureRuntimeSettings {
  assert(message && typeof message === 'object' && 'type' in message && message.type === 'ready'
    && 'runtimeSettings' in message && message.runtimeSettings && typeof message.runtimeSettings === 'object',
    'Unexpected web acceptance startup message');

  const settings = message.runtimeSettings;

  assert('maxToolCallIterations' in settings && typeof settings.maxToolCallIterations === 'number'
    && Number.isSafeInteger(settings.maxToolCallIterations) && settings.maxToolCallIterations > 0,
    'Invalid web acceptance runtime settings');

  assert('maxWebProviderCalls' in settings && (settings.maxWebProviderCalls === null
    || (typeof settings.maxWebProviderCalls === 'number' && Number.isSafeInteger(settings.maxWebProviderCalls) && settings.maxWebProviderCalls >= 0)),
    'Invalid web acceptance provider allowance');
  assert('maxWebEstimatedCostUsd' in settings && (settings.maxWebEstimatedCostUsd === null
    || (typeof settings.maxWebEstimatedCostUsd === 'number' && Number.isFinite(settings.maxWebEstimatedCostUsd) && settings.maxWebEstimatedCostUsd >= 0)),
    'Invalid web acceptance cost allowance');

  return { maxToolCallIterations: settings.maxToolCallIterations,
    maxWebProviderCalls: settings.maxWebProviderCalls, maxWebEstimatedCostUsd: settings.maxWebEstimatedCostUsd };
}

async function freePort(): Promise<number> {
  const server = createServer();

  await new Promise<void>((done, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', done);
  });

  const address = server.address();

  assert(address && typeof address === 'object' && ![3000, 3001].includes(address.port));
  await new Promise<void>(done => server.close(() => done()));

  return address.port;
}

export function fixtureEnvironment(
  template: string,
  root: string,
  directory: string,
  base: string,
  frontendOrigin: string,
  ledger: string,
  options: { offline?: boolean; environment?: Readonly<Record<string, string | undefined>> } = {},
): Record<string, string> {
  const { offline = false, environment = process.env } = options;
  const nonce = randomBytes(24).toString('hex');
  const env = inheritedFixtureEnvironment(environment);

  const auditVerifier = readWebQualityAuditVerifier(environment.GAIA_WEB_QUALITY_AUDIT_VERIFIER);

  if (auditVerifier) {
    env.GAIA_WEB_QUALITY_AUDIT_VERIFIER = JSON.stringify(auditVerifier);
    env.GAIA_CONFIG_tools_web_auditVerifier = JSON.stringify(auditVerifier);
  }

  for (const match of template.matchAll(/\$\{([A-Z0-9_]+)(?::-.*?)?\}/g)) {
    if (match[1].endsWith('_ENABLED')) env[match[1]] = 'false';
    if (match[1].endsWith('_API_KEY') && !match[1].endsWith('_ALLOW_API_KEY')) env[match[1]] = 'fixture-unused';
  }

  for (const name of ['OPENAI_API_KEY', 'TAVILY_AI_API_KEY', 'FIRECRAWL_API_KEY']) {
    if (!offline) assert(environment[name]?.trim(), `Live web acceptance requires explicitly supplied ${name}`);

    env[name] = offline ? 'fixture-unused' : environment[name]!.trim();
  }

  Object.assign(env, createAcceptanceAuthEnvironment(base), {
    HOST: '127.0.0.1', PORT: new URL(base).port, API_BASE_URL: base, PUBLIC_API_BASE_URL: `${base}/api/v1`,
    FRONTEND_BASE_URL: frontendOrigin, ALLOWED_ORIGINS: `${base},${frontendOrigin}`, FRONTEND_ALLOWED_URLS: frontendOrigin,
    AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY: frontendOrigin, NODE_ENV: 'development', GAIA_ENV: 'development',
    GAIA_FRAMEWORK_CONFIG_DIR: directory, GAIA_DEPLOYMENT_MODE: 'standalone', GAIA_PROCESS_ROLE: 'combined', USE_HTTPS: 'false',
    DATABASE_TYPE: 'sqlite', SQLITE_FILENAME: join(directory, 'candidate.sqlite'), DATABASE_MIGRATIONS_MODE: 'auto',
    REDIS_ENABLED: 'false', QUEUE_PROVIDER: 'memory', GAIA_ROUTING_PROVIDER: 'local', GAIA_RATE_LIMIT_PROVIDER: 'memory',
    RUNS_QUEUE_ENABLED: 'true', RUNS_RECOVERY_PROJECTION_ENABLED: 'true', RUNS_RECOVERY_QUEUE_ENABLED: 'true',
    INITIAL_OWNER_EMAIL: `web-${nonce}@example.test`, INITIAL_OWNER_PASSWORD: `Fixture-${nonce}!`,
    GAIA_AUTH_EMAIL_ENABLED: 'true', AUTH_CLIENT_WEB_ENABLED: 'true', GAIA_ACCESS_MODE: 'restricted', PASSWORD_RESET_TOKEN_HMAC_KEY: nonce,
    EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: nonce, IDENTITY_LINK_TOKEN_HMAC_KEY: nonce, TOOL_APPROVALS_ENABLED: 'false',
    // Generated once for this disposable backend; the retained env is reused on restart.
    TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    BLOB_STORAGE_ENABLED: 'true', BLOB_STORAGE_PROVIDER: 'filesystem', BLOB_STORAGE_FILESYSTEM_ROOT: join(directory, 'blobs'),
    BLOB_STORAGE_DELIVERY_SIGNING_KEY: nonce, ENABLE_KNOWLEDGE_GRAPH: 'false', CODE_REVIEW_ENABLED: 'false',
    OTEL_ENABLED: 'false', OTEL_SDK_DISABLED: 'true', LOG_LEVEL: 'error', OPENAI_LLM_PROVIDER_ENABLED: 'true',
    DEFAULT_MODEL: 'openai/gpt-5.4-mini', WEB_TOOL_ENABLED: 'true',
    WEB_FIRECRAWL_FALLBACK_ENABLED: 'true',
    GAIA_CONFIG_tools_web_estimatedCosts: JSON.stringify({ tavilySearch: 0.05, tavilyAdvancedSearch: 0.05, tavilyExtract: 0.05, firecrawlExtract: 0.05 }),
    AZURE_SPEECH_KEY: 'fixture-unused', AZURE_SPEECH_REGION: 'eastus', AWS_DEFAULT_REGION: 'us-east-1', AWS_EC2_METADATA_DISABLED: 'true',
    VOICE_MEDIA_LIVEKIT_API_URL: 'http://127.0.0.1:9', VOICE_MEDIA_LIVEKIT_WEBSOCKET_URL: 'ws://127.0.0.1:9',
    VOICE_MEDIA_LIVEKIT_API_KEY: 'fixture-unused', VOICE_MEDIA_LIVEKIT_API_SECRET: nonce, VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK: 'true',
    GAIA_CONFIG_voiceMedia_backendModels: '{}', GAIA_WEB_ACCEPTANCE_PROCESS: 'true', GAIA_WEB_ACCEPTANCE_LEDGER: ledger,
    TSX_TSCONFIG_PATH: join(root, 'packages/backend-core/tsconfig.test.json'),
    GAIA_WEB_ACCEPTANCE_OFFLINE_SMOKE: environment.GAIA_WEB_ACCEPTANCE_OFFLINE_SMOKE === '1' ? '1' : '0',
    GAIA_WEB_ACCEPTANCE_TRACE_MODELS: environment.GAIA_WEB_ACCEPTANCE_TRACE_MODELS === '1' ? '1' : '0',
    GAIA_WEB_ACCEPTANCE_CEILING_CENTS: environment.GAIA_WEB_ACCEPTANCE_CEILING_CENTS ?? '2000',
  });

  return env;
}

function inheritedFixtureEnvironment(environment: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {};

  for (const name of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) {
    if (environment[name]) env[name] = environment[name]!;
  }

  for (const name of ['GAIA_WEB_QUALITY_MODEL_OVERRIDES', 'GAIA_WEB_QUALITY_MAX_TOKENS',
    'GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT', 'GAIA_WEB_QUALITY_REASONING_EFFORT']) {
    if (environment[name] !== undefined) env[name] = environment[name]!;
  }

  return env;
}
