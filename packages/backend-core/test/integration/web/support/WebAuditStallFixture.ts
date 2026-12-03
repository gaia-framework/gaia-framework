import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { fixtureEnvironment } from '../../../acceptance/web/support/runtime/WebBackendFixture.ts';
import { createWebFixtureSession } from '../../../acceptance/web/support/runtime/WebFixtureSession.ts';

/** A real disposable backend with dummy credentials and no paid acceptance transport. */
export async function startWebAuditStallFixture(providerBase: string) {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-audit-integration-'));
  let child: ChildProcess | undefined;
  let base: string;
  let env: Record<string, string>;
  let session: Awaited<ReturnType<typeof createWebFixtureSession>>;
  let logs = '';
  const auditHeaders: number[] = [];

  async function stop(): Promise<void> {
    if (child?.exitCode !== null || child.signalCode !== null) return;

    const processToStop = child;
    const exited = new Promise<void>(done => processToStop.once('exit', () => done()));
    const timer = setTimeout(() => processToStop.kill(), 10_000);

    if (processToStop.connected) processToStop.send({ type: 'shutdown' });
    else processToStop.kill();

    try { await exited; } finally { clearTimeout(timer); }
  }

  async function start(): Promise<void> {
    child = spawn(process.execPath, [fileURLToPath(new URL('./WebAuditStallWorker.ts', import.meta.url))], {
      cwd: directory, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });

    for (const output of [child.stdout, child.stderr]) output?.on('data', chunk => {
      let safe = String(chunk);

      for (const [name, value] of Object.entries(env)) {
        if (/KEY|TOKEN|SECRET|PASSWORD/.test(name) && value.length > 8) safe = safe.replaceAll(value, '[redacted]');
      }

      logs = (logs + safe).slice(-6000);
    });

    child.on('message', message => {
      if (message && typeof message === 'object' && 'type' in message && message.type === 'audit_headers'
        && 'status' in message && typeof message.status === 'number') auditHeaders.push(message.status);
    });

    await new Promise<void>((done, reject) => {
      const timer = setTimeout(() => reject(new Error(`Audit fixture startup deadline: ${logs}`)), 120_000);
      const receive = (message: unknown) => {
        if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'ready') return;

        clearTimeout(timer);
        child?.off('message', receive);
        done();
      };

      child!.on('message', receive);
      child!.once('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      child!.once('exit', () => {
        clearTimeout(timer);
        reject(new Error(`Audit fixture exited: ${logs}`));
      });
    });
    session = await createWebFixtureSession(base, base, { email: env.INITIAL_OWNER_EMAIL, password: env.INITIAL_OWNER_PASSWORD });
  }

  async function close(): Promise<void> {
    await stop();

    const owned = await realpath(directory);

    assert.equal(dirname(owned), await realpath(tmpdir()));
    assert(owned.split(/[\\/]/).at(-1)?.startsWith('gaia-web-audit-integration-'));
    assert.equal(resolve(directory), resolve(owned));
    await rm(owned, { recursive: true, force: true });
  }

  try {
    const root = fileURLToPath(new URL('../../../../../../', import.meta.url));

    base = `http://127.0.0.1:${await freePort()}`;

    const template = await readFile(join(root, 'apps/backend/config.yaml'), 'utf8');
    const environment = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'COMSPEC', 'PATHEXT',
      'USERPROFILE', 'LOCALAPPDATA', 'APPDATA'].map(key => [key, process.env[key]]));

    env = fixtureEnvironment(template, root, directory, base, base, join(directory, 'unused-ledger'), { offline: true, environment });
    Object.assign(env, { GAIA_WEB_AUDIT_FIXTURE: 'true', GAIA_WEB_AUDIT_PROVIDER_BASE: providerBase,
      GAIA_WEB_ACCEPTANCE_OFFLINE_SMOKE: '1', WEB_FIRECRAWL_FALLBACK_ENABLED: 'false' });
    await writeFile(join(directory, 'config.yaml'), template);

    await start();

    return {
      close, base, diagnostics: () => logs, headerCount: () => auditHeaders.length,
      async restart() {
        await stop();
        await start();
      },
      async waitForAuditHeaders(previousCount: number, status: number): Promise<void> {
        const deadline = Date.now() + 20_000;

        while (auditHeaders.length === previousCount && Date.now() < deadline) await delay(20);

        assert.equal(auditHeaders.length, previousCount + 1, `One actual audit response received: ${logs}`);
        assert.equal(auditHeaders[previousCount], status);
      },
      async request(route: string, body?: unknown) {
        const response = await session(route, { method: body === undefined ? 'GET' : 'POST',
          body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
        const value: unknown = await response.json();

        assert([200, 202].includes(response.status), `${route}: HTTP ${response.status}: ${JSON.stringify(value)}`);

        return value;
      },
      async events(runId: string): Promise<string> {
        const response = await session(`/runs/${runId}/events`, { signal: AbortSignal.timeout(30_000) });

        assert.equal(response.status, 200);

        return response.text();
      },
    };
  } catch (error) {
    await close();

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

  assert(address && typeof address === 'object');
  await new Promise<void>(done => server.close(() => done()));

  return address.port;
}
