import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { openSync, closeSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixtureEnvironment } from '../../videos/support/VideoBackendFixture.ts';

// Cold Windows SDK imports are measured separately from actual server startup.
const importTimeoutMs = 240_000;
const startupTimeoutMs = 90_000;
export const backendSmokeSetupTimeoutMs = importTimeoutMs + startupTimeoutMs + 30_000;

export async function startBackendSmokeFixture() {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-openapi-smoke-'));
  let child: ChildProcess | undefined;
  const reservation = createServer();
  await new Promise<void>((done, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', done);
  });
  const address = reservation.address();
  assert(address && typeof address !== 'string');
  await new Promise<void>((done) => reservation.close(() => done()));
  const base = `http://127.0.0.1:${address.port}`;
  const prefix = '/candidate/v2';
  const root = fileURLToPath(new URL('../../../../../../', import.meta.url));
  const template = await readFile(join(root, 'apps/backend/config.yaml'), 'utf8');
  const env: Record<string, string> = {
    ...fixtureEnvironment(template, directory, base),
    API_BASE_PATH: prefix,
    PUBLIC_API_BASE_URL: `${base}${prefix}`,
    GAIA_CONFIG_openapi_enabled: 'true',
    GAIA_OPENAPI_FIXTURE: 'true',
    DELEGATION_MODE: 'prepare',
    DELEGATION_PLANNING_ENABLED:'true',
  };
  await writeFile(join(directory, 'config.yaml'), template);
  const logPath = join(directory, 'candidate.log');
  async function close() {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((done) => child!.once('exit', () => done()));
      const timer = setTimeout(() => child?.kill(), 10_000);
      if (child.connected) child.send({ type: 'shutdown' });
      else child.kill();
      await exited.finally(() => clearTimeout(timer));
    }
    const owned = resolve(directory);
    assert.equal(dirname(owned), resolve(tmpdir()));
    assert(owned.split(/[\\/]/).at(-1)?.startsWith('gaia-openapi-smoke-'));
    await rm(owned, { recursive: true, force: true });
  }
  try {
    const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
    const log = openSync(logPath, 'a');
    try {
      child = spawn(
        process.execPath,
        ['--import', loader, fileURLToPath(new URL('./BackendSmokeWorker.ts', import.meta.url))],
        {
          cwd: directory,
          env,
          detached: true,
          windowsHide: true,
          stdio: ['ignore', log, log, 'ipc'],
        },
      );
    } finally {
      closeSync(log);
    }
    await new Promise<void>((done, reject) => {
      let started = false;
      let imported = false;
      const fail = async (message: string) => {
        let logs = await readFile(logPath, 'utf8');
        for (const [key, value] of Object.entries(env))
          if (/KEY|TOKEN|SECRET|PASSWORD/.test(key) && value.length > 8) logs = logs.replaceAll(value, '[redacted]');
        reject(new Error(`${message}: ${logs.slice(-6000)}`));
      };
      let timer = setTimeout(() => {
        void fail('Candidate module loading timed out');
      }, importTimeoutMs);
      child!.on('message', (message) => {
        if (typeof message !== 'object' || message === null || !('type' in message)) return;
        if (message.type === 'imported' && !imported) {
          imported = true;
          clearTimeout(timer);
          timer = setTimeout(() => {
            void fail('Candidate server startup timed out');
          }, startupTimeoutMs);
          return;
        }
        if (message.type !== 'ready' || !imported || started) return;
        clearTimeout(timer);
        started = true;
        done();
      });
      child!.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child!.once('exit', () => {
        clearTimeout(timer);
        if (!started) void fail('Candidate exited before readiness');
      });
    });
    const login = await fetch(`${base}${prefix}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web' },
      body: JSON.stringify({ email: env.INITIAL_OWNER_EMAIL, password: env.INITIAL_OWNER_PASSWORD }),
      signal: AbortSignal.timeout(15_000),
    });
    assert.equal(login.status, 200, 'Disposable owner login');
    const authentication = (await login.json()) as { csrfToken: string };
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    assert(cookie && authentication.csrfToken);
    const headers = {
      cookie,
      origin: base,
      'x-gaia-client': 'gaia-web',
      'x-gaia-csrf': authentication.csrfToken,
      'Content-Type': 'application/json',
    };
    const credentialsPath = join(directory, 'browser-session.json');
    await writeFile(
      credentialsPath,
      JSON.stringify(
        {
          base,
          prefix,
          pid: child.pid,
          directory,
          email: env.INITIAL_OWNER_EMAIL,
          password: env.INITIAL_OWNER_PASSWORD,
          headers,
        },
        null,
        2,
      ),
    );
    return {
      base,
      prefix,
      headers,
      credentialsPath,
      close,
      detach() {
        child!.disconnect();
        child!.unref();
      },
      request(
        route: string,
        body?: unknown,
        method = body === undefined ? 'GET' : 'POST',
        extra: Record<string, string> = {},
      ) {
        return fetch(`${base}${prefix}${route}`, {
          headers: { ...headers, ...extra },
          method,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(30_000),
        });
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
