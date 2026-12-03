import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { googleRecoveryEnvironment } from './GoogleRecoveryEnvironment.ts';
import { startSimulatedGoogleProvider } from './SimulatedGoogleProvider.ts';

export interface RecoveryReply {
  status: number;
  value: Record<string, unknown>;
}

export async function startGoogleRecoveryFixture() {
  let directory = '';
  let provider: Awaited<ReturnType<typeof startSimulatedGoogleProvider>> | undefined;
  let base = '';
  let env: Record<string, string> = {};
  let loader = '';
  let child: ChildProcess | undefined;
  let headers: Record<string, string> = {};
  let startupLogs = '';

  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;

    const exiting = new Promise<void>(done => child!.once('exit', () => done()));
    const timer = setTimeout(() => child?.kill(), 10_000);

    if (child.connected) child.send({ type: 'shutdown' });
    else child.kill();

    try {
      await exiting;
    } finally {
      clearTimeout(timer);
    }
  }

  async function start() {
    startupLogs = '';
    child = spawn(
      process.execPath,
      ['--import', loader, fileURLToPath(new URL('./GoogleRecoveryWorker.ts', import.meta.url))],
      {
        cwd: directory,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      },
    );
    // Keep diagnostics private even though the isolated process holds only synthetic credentials.
    for (const stream of [child.stdout, child.stderr]) {
      stream?.on('data', data => { startupLogs = (startupLogs + String(data)).slice(-64_000); });
    }

    await new Promise<void>((done, reject) => {
      const timer = setTimeout(() => reject(new Error('Isolated Google recovery startup deadline exceeded')), 240_000);
      child!.once('message', message => {
        clearTimeout(timer);

        if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'ready') done();
        else reject(new Error('Isolated Google recovery sent an unexpected startup message'));
      });
      child!.once('error', () => {
        clearTimeout(timer);
        reject(new Error('Isolated Google recovery process failed to start'));
      });
      child!.once('exit', () => {
        clearTimeout(timer);
        reject(new Error('Isolated Google recovery process exited before readiness'));
      });
    });

    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web' },
      body: JSON.stringify({ email: env.INITIAL_OWNER_EMAIL, password: env.INITIAL_OWNER_PASSWORD }),
      signal: AbortSignal.timeout(15_000),
    });

    assert.equal(login.status, 200, 'Disposable fixture owner signs in normally');

    const auth = await login.json() as { csrfToken: string };

    headers = {
      Cookie: login.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; '),
      Origin: base,
      'x-gaia-client': 'gaia-web',
      'X-GAIA-CSRF': auth.csrfToken,
      'Content-Type': 'application/json',
    };
  }

  async function request(
    route: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST'
  ): Promise<RecoveryReply> {
    const response = await fetch(`${base}/api/v1${route}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });

    return { status: response.status, value: await response.json() as Record<string, unknown> };
  }

  async function close() {
    await stop();
    await provider?.close();
    if (!directory) return;

    const owned = resolve(directory);

    assert.equal(dirname(owned), resolve(tmpdir()));
    assert(basename(owned).startsWith('gaia-google-recovery-'));

    await rm(owned, { recursive: true, force: true });
  }

  try {
    directory = await mkdtemp(join(tmpdir(), 'gaia-google-recovery-'));
    provider = await startSimulatedGoogleProvider();
    base = `http://127.0.0.1:${await freePort()}`;

    const root = fileURLToPath(new URL('../../../../../../', import.meta.url));

    const template = await readFile(join(root, 'apps/backend/config.yaml'), 'utf8');

    env = googleRecoveryEnvironment(template, root, directory, base, provider.base);
    loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

    await writeFile(join(directory, 'config.yaml'), template);
    await start();
  } catch (error) {
    try {
      const evidence = process.env.GAIA_GOOGLE_RECOVERY_EVIDENCE_DIRECTORY;

      if (evidence) {
        assert(isAbsolute(evidence), 'Recovery evidence directory must be absolute');

        await mkdir(evidence, { recursive: true });
        await writeFile(join(evidence, `${basename(directory)}-startup.log`), startupLogs);
      }
    } finally {
      await close();
    }

    throw error;
  }

  assert(provider);
  const simulatedProvider = provider;

  return {
    base,
    directory,
    provider: simulatedProvider,
    request,
    close,
    async restart() {
      await stop();
      await start();
    },
    async connect() {
      const started = await request('/integrations/google/oauth/start', {
        capabilities: ['gmail.read', 'gmail.send', 'drive.read'],
        redirectUri: `${base}/fixture/return`,
      });

      assert.equal(started.status, 200);

      const authorizationUrl = new URL(String(started.value.url));

      assert.equal(authorizationUrl.origin, simulatedProvider.base, 'Synthetic consent must remain on the owned provider');

      const consent = await fetch(authorizationUrl, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });

      assert.equal(consent.status, 302);
      const callbackUrl = new URL(consent.headers.get('location')!);

      assert.equal(callbackUrl.origin, base, 'Synthetic callback must remain on the owned backend');

      const callback = await fetch(callbackUrl, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });

      assert.equal(callback.status, 302);
      assert.equal(new URL(callback.headers.get('location')!).searchParams.get('integrationStatus'), 'connected');

      const transaction = await request(`/integrations/google/oauth/transactions/${started.value.txnId}`);

      assert.equal(transaction.value.status, 'connected');
    },
  };
}

async function freePort(): Promise<number> {
  const reservation = createServer();

  await new Promise<void>((done, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', done);
  });

  const address = reservation.address();

  assert(address && typeof address === 'object');

  await new Promise<void>(done => reservation.close(() => done()));

  return address.port;
}

export async function eventually<T>(read: () => Promise<T>, matches: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = await read();
    if (matches(value)) return value;

    await delay(100);
  }

  throw new Error('Isolated Google recovery did not reach the expected state');
}
