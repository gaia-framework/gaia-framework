import assert from 'node:assert/strict';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createAcceptanceAuthEnvironment } from '../../../acceptance/approvals/support/acceptanceAuthEnvironment.ts';

export interface FixtureReply {
  status: number;
  value: Record<string, unknown>;
}

export async function startVideoBackendFixture() {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-video-integration-'));
  let child: ChildProcess | undefined;
  let logs = '';

  async function close(options: { preserveDirectory?: boolean } = {}): Promise<void> {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((done) => child!.once('exit', () => done()));
      const timer = setTimeout(() => child?.kill(), 10_000);

      if (child.connected) child.send({ type: 'shutdown' });
      else child.kill();

      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
    }

    const owned = resolve(directory);

    assert.equal(dirname(owned), resolve(tmpdir()));
    assert(owned.split(/[\\/]/).at(-1)?.startsWith('gaia-video-integration-'));

    if (options.preserveDirectory) await writeFile(join(owned, 'fixture-process.log'), logs);
    else await rm(owned, { recursive: true, force: true });
  }

  try {
    const base = `http://127.0.0.1:${await freePort()}`;
    const root = fileURLToPath(new URL('../../../../../../', import.meta.url));
    const template = await readFile(join(root, 'apps/backend/config.yaml'), 'utf8');
    const env = fixtureEnvironment(template, directory, base);

    await promisify(execFile)(
      process.env.FFMPEG_PATH ?? 'ffmpeg',
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=orange:s=1280x720:r=24',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000',
        '-t',
        '3',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        env.GAIA_VIDEO_FIXTURE_PATH,
      ],
      { timeout: 20_000, windowsHide: true },
    );
    await writeFile(join(directory, 'config.yaml'), template);

    child = spawn(
      process.execPath,
      [fileURLToPath(new URL('./VideoBackendWorker.ts', import.meta.url))],
      {
        cwd: directory,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      },
    );

    for (const output of [child.stdout, child.stderr]) {
      output?.on('data', (data) => {
        logs = (logs + String(data)).slice(-6000);
      });
    }

    const startupFailure = (message: string): Error => {
      let safeLogs = logs;

      for (const [name, value] of Object.entries(env)) {
        if (/KEY|TOKEN|SECRET|PASSWORD/.test(name) && value.length > 8) {
          safeLogs = safeLogs.replaceAll(value, '[redacted]');
        }
      }

      return new Error(`${message}: ${safeLogs}`);
    };

    await new Promise<void>((done, reject) => {
      const timer = setTimeout(
        () => reject(startupFailure('Video fixture startup deadline exceeded')),
        90_000,
      );

      child!.once('message', (message) => {
        assert(
          typeof message === 'object' &&
          message !== null &&
          'type' in message &&
          message.type === 'ready',
        );
        clearTimeout(timer);
        done();
      });
      child!.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child!.once('exit', () => {
        clearTimeout(timer);
        reject(startupFailure('Video fixture exited before startup'));
      });
    });

    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web' },
      body: JSON.stringify({
        email: env.INITIAL_OWNER_EMAIL,
        password: env.INITIAL_OWNER_PASSWORD,
      }),
      signal: AbortSignal.timeout(15_000),
    });

    assert.equal(login.status, 200, 'Disposable owner login');
    const auth = (await login.json()) as { csrfToken: string };
    const headers = {
      cookie: login.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; '),
      origin: base,
      'x-gaia-client': 'gaia-web',
      'x-gaia-csrf': auth.csrfToken,
      'Content-Type': 'application/json',
    };

    return {
      base,
      directory,
      close,
      videoBytes: await readFile(env.GAIA_VIDEO_FIXTURE_PATH),
      async request(
        route: string,
        body?: unknown,
        method = body === undefined ? 'GET' : 'POST',
      ): Promise<FixtureReply> {
        const response = await fetch(`${base}/api/v1${route}`, {
          headers,
          method,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(30_000),
        });

        return {
          status: response.status,
          value: (await response.json()) as Record<string, unknown>,
        };
      },
    };
  } catch (error) {
    await close({ preserveDirectory: true });

    throw error;
  }
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', done);
  });
  const address = server.address();
  assert(address && typeof address === 'object' && ![3000, 3001].includes(address.port));
  await new Promise<void>((done) => server.close(() => done()));
  return address.port;
}

export function fixtureEnvironment(
  template: string,
  directory: string,
  base: string,
): Record<string, string> {
  const nonce = randomBytes(24).toString('hex');
  const env: Record<string, string> = {};

  for (const name of [
    'PATH',
    'Path',
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'COMSPEC',
    'PATHEXT',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
  ]) {
    if (process.env[name]) env[name] = process.env[name]!;
  }
  for (const match of template.matchAll(/\$\{([A-Z0-9_]+)(?::-.*?)?\}/g)) {
    if (match[1].endsWith('_ENABLED')) env[match[1]] = 'false';
    if (match[1].endsWith('_API_KEY') && !match[1].endsWith('_ALLOW_API_KEY'))
      env[match[1]] = 'fixture-unused';
  }

  Object.assign(env, createAcceptanceAuthEnvironment(base), {
    HOST: '127.0.0.1',
    PORT: new URL(base).port,
    API_BASE_URL: base,
    PUBLIC_API_BASE_URL: `${base}/api/v1`,
    FRONTEND_BASE_URL: base,
    ALLOWED_ORIGINS: base,
    FRONTEND_ALLOWED_URLS: base,
    AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY: base,
    NODE_ENV: 'development',
    GAIA_ENV: 'development',
    GAIA_FRAMEWORK_CONFIG_DIR: directory,
    GAIA_DEPLOYMENT_MODE: 'standalone',
    GAIA_PROCESS_ROLE: 'combined',
    USE_HTTPS: 'false',
    DATABASE_TYPE: 'sqlite',
    SQLITE_FILENAME: join(directory, 'candidate.sqlite'),
    DATABASE_MIGRATIONS_MODE: 'auto',
    REDIS_ENABLED: 'false',
    QUEUE_PROVIDER: 'memory',
    GAIA_ROUTING_PROVIDER: 'local',
    GAIA_RATE_LIMIT_PROVIDER: 'memory',
    INITIAL_OWNER_EMAIL: `video-${nonce}@example.test`,
    INITIAL_OWNER_PASSWORD: `Fixture-${nonce}!`,
    GAIA_AUTH_EMAIL_ENABLED: 'true',
    GAIA_ACCESS_MODE: 'restricted',
    PASSWORD_RESET_TOKEN_HMAC_KEY: nonce,
    EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: nonce,
    IDENTITY_LINK_TOKEN_HMAC_KEY: nonce,
    TOOL_APPROVALS_ENABLED: 'true',
    TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    GAIA_CONFIG_toolApprovals_functions: JSON.stringify({
      generate_video: {
        mode: 'always',
        approvalCategory: 'video_fixture',
        summary: 'Approve synthetic video',
      },
    }),
    BLOB_STORAGE_ENABLED: 'true',
    BLOB_STORAGE_PROVIDER: 'filesystem',
    BLOB_STORAGE_FILESYSTEM_ROOT: join(directory, 'blobs'),
    BLOB_STORAGE_DELIVERY_SIGNING_KEY: nonce,
    ENABLE_KNOWLEDGE_GRAPH: 'false',
    CODE_REVIEW_ENABLED: 'false',
    OTEL_ENABLED: 'false',
    OTEL_SDK_DISABLED: 'true',
    LOG_LEVEL: 'error',
    OPENAI_API_KEY: 'fixture-unused',
    OPENAI_LLM_PROVIDER_ENABLED: 'true',
    DEFAULT_MODEL: 'video-fixture/seed',
    GOOGLE_AI_API_KEY: 'fixture-unused',
    GOOGLE_VIDEOS_PROVIDER_ENABLED: 'true',
    VIDEO_GENERATION_TOOL_ENABLED: 'true',
    AZURE_SPEECH_KEY: 'fixture-unused',
    AZURE_SPEECH_REGION: 'eastus',
    AWS_DEFAULT_REGION: 'us-east-1',
    AWS_EC2_METADATA_DISABLED: 'true',
    FFPROBE_PATH: process.env.FFPROBE_PATH ?? 'ffprobe',
    VOICE_MEDIA_LIVEKIT_API_URL: 'http://127.0.0.1:9',
    VOICE_MEDIA_LIVEKIT_WEBSOCKET_URL: 'ws://127.0.0.1:9',
    VOICE_MEDIA_LIVEKIT_API_KEY: 'fixture-unused',
    VOICE_MEDIA_LIVEKIT_API_SECRET: nonce,
    VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK: 'true',
    GAIA_CONFIG_voiceMedia_backendModels: '{}',
    GAIA_VIDEO_FIXTURE_PROCESS: 'true',
    GAIA_VIDEO_FIXTURE_PATH: join(directory, 'synthetic.mp4'),
  });

  return env;
}
