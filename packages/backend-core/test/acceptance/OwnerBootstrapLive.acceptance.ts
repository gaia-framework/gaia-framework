import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const backendDirectory = join(repositoryRoot, 'apps', 'backend');
const acceptanceDirectory = await mkdtemp(join(tmpdir(), 'gaia-owner-bootstrap-'));
const databasePath = join(acceptanceDirectory, 'owner-bootstrap.sqlite');
const port = await findAvailablePort();
const initialEmail = 'initial-owner@example.invalid';
const recoveredEmail = 'recovered-owner@example.invalid';
const initialPassword = createPassword();
const recoveredPassword = createPassword();
const baseEnvironment = createEnvironment(port, databasePath, initialEmail, initialPassword);

try {
  runCommand('build/commands/migrate.js', [], baseEnvironment);

  const firstStartup = await startBackend(baseEnvironment);
  await assertOwnerLogin(port, initialEmail, initialPassword);
  const originalCompletedAt = inspectBootstrap(databasePath).completedAt;
  assert.ok(originalCompletedAt);
  await stopBackend(firstStartup.process);

  const staleEnvironment = {
    ...baseEnvironment,
    INITIAL_OWNER_EMAIL: 'stale-value-that-must-be-ignored',
    INITIAL_OWNER_PASSWORD: 'x',
  };
  const sealedRestart = await startBackend(staleEnvironment);
  assert.match(sealedRestart.logs(), /Remove INITIAL_OWNER_EMAIL and INITIAL_OWNER_PASSWORD/);
  await assertOwnerLogin(port, initialEmail, initialPassword);
  await stopBackend(sealedRestart.process);

  removeOwnersOutOfBand(databasePath);
  const failedStartup = await startBackendExpectingFailure(staleEnvironment);
  assert.match(failedStartup, /owner:recover/);

  const recovery = runCommand(
    'build/commands/recover-owner.js',
    ['--email', recoveredEmail, '--password-stdin', '--confirm', 'RECOVER_OWNER_AUTHORITY'],
    staleEnvironment,
    `${recoveredPassword}\n`,
  );
  assert.doesNotMatch(recovery, new RegExp(escapeRegExp(recoveredPassword)));

  const recoveredState = inspectBootstrap(databasePath);
  assert.equal(recoveredState.completedAt, originalCompletedAt);
  assert.equal(recoveredState.ownerCount, 1);
  assert.equal(recoveredState.recoveryAuditCount, 1);

  const recoveredRestart = await startBackend(staleEnvironment);
  await assertOwnerLogin(port, recoveredEmail, recoveredPassword);
  await stopBackend(recoveredRestart.process);

  console.info('Owner bootstrap live acceptance passed.');
} finally {
  await removeAcceptanceDirectory(acceptanceDirectory);
}

function createEnvironment(
  selectedPort: number,
  selectedDatabasePath: string,
  ownerEmail: string,
  ownerPassword: string,
): NodeJS.ProcessEnv {
  const nonce = randomBytes(24).toString('hex');
  const kid = `acceptance-${nonce.slice(0, 12)}`;
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return {
    ...process.env,
    GAIA_FRAMEWORK_CONFIG_DIR: backendDirectory,
    NODE_ENV: 'development',
    LOG_LEVEL: 'info',
    DATABASE_TYPE: 'sqlite',
    SQLITE_FILENAME: selectedDatabasePath,
    DATABASE_MIGRATIONS_MODE: 'auto',
    GAIA_DEPLOYMENT_MODE: 'standalone',
    PORT: String(selectedPort),
    HOST: '127.0.0.1',
    API_BASE_URL: `http://127.0.0.1:${selectedPort}`,
    PUBLIC_API_BASE_URL: `http://127.0.0.1:${selectedPort}/api/v1`,
    FRONTEND_BASE_URL: `http://127.0.0.1:${selectedPort}`,
    ALLOWED_ORIGINS: `http://127.0.0.1:${selectedPort}`,
    USE_HTTPS: 'false',
    GAIA_AUTH_EMAIL_ENABLED: 'true',
    GAIA_AUTH_AZURE_ENABLED: 'false',
    GAIA_AUTH_APPLE_ENABLED: 'false',
    GAIA_ACCESS_MODE: 'restricted',
    INITIAL_OWNER_EMAIL: ownerEmail,
    INITIAL_OWNER_PASSWORD: ownerPassword,
    JWT_ISSUER: 'gaia-owner-bootstrap-acceptance',
    AUTH_ACCESS_TOKEN_ACTIVE_KID: kid,
    AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64: Buffer.from(privatePem).toString('base64'),
    AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON: JSON.stringify({ [kid]: Buffer.from(publicPem).toString('base64') }),
    AUTH_REFRESH_TOKEN_HMAC_KEY: `refresh-${nonce}`,
    AUTH_CSRF_HMAC_KEY: `csrf-${nonce}`,
    TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    PASSWORD_RESET_TOKEN_HMAC_KEY: `reset-${nonce}`,
    EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: `confirmation-${nonce}`,
    IDENTITY_LINK_TOKEN_HMAC_KEY: `identity-${nonce}`,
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
  };
}

function createPassword(): string {
  return `Gaia-${randomBytes(24).toString('base64url')}aA1`;
}

function runCommand(
  entrypoint: string,
  args: string[],
  environment: NodeJS.ProcessEnv,
  input?: string,
): string {
  const result = spawnSync(process.execPath, [entrypoint, ...args], {
    cwd: backendDirectory,
    env: environment,
    encoding: 'utf8',
    input,
    timeout: 300_000,
  });
  if (result.status !== 0) {
    const termination = result.error
      ? `\nTermination: ${result.error.message}`
      : result.signal
        ? `\nSignal: ${result.signal}`
        : '';
    throw new Error(`Command failed: ${entrypoint}${termination}\n${sanitizeOutput(result.stdout, result.stderr)}`);
  }
  return `${result.stdout ?? ''}${result.stderr ?? ''}`;
}

async function startBackend(environment: NodeJS.ProcessEnv): Promise<{
  process: ChildProcessWithoutNullStreams;
  logs: () => string;
}> {
  const child = spawn(process.execPath, ['build/start.js'], {
    cwd: backendDirectory,
    env: environment,
    stdio: 'pipe',
  });
  let output = '';
  child.stdout.on('data', chunk => { output += String(chunk); });
  child.stderr.on('data', chunk => { output += String(chunk); });

  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Backend exited before readiness.\n${sanitizeOutput(output)}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${environment.PORT}/health/ready`);
      if (response.ok) return { process: child, logs: () => output };
    } catch {
      // Startup is still in progress.
    }
    await delay(250);
  }
  await stopBackend(child);
  throw new Error(`Backend readiness timed out.\n${sanitizeOutput(output)}`);
}

async function startBackendExpectingFailure(environment: NodeJS.ProcessEnv): Promise<string> {
  const child = spawn(process.execPath, ['build/start.js'], {
    cwd: backendDirectory,
    env: environment,
    stdio: 'pipe',
  });
  let output = '';
  child.stdout.on('data', chunk => { output += String(chunk); });
  child.stderr.on('data', chunk => { output += String(chunk); });

  await Promise.race([
    new Promise<void>((resolveClose) => child.once('close', () => resolveClose())),
    delay(60_000).then(() => { throw new Error('Authority-invalid backend did not exit.'); }),
  ]);
  assert.notEqual(child.exitCode, 0);
  return output;
}

async function stopBackend(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null) return;
  const exit = new Promise<void>(resolveExit => child.once('exit', () => resolveExit()));
  child.kill('SIGTERM');
  const stoppedGracefully = await Promise.race([
    exit.then(() => true),
    delay(15_000).then(() => false),
  ]);
  if (stoppedGracefully || child.exitCode !== null) return;

  child.kill('SIGKILL');
  await Promise.race([
    exit,
    delay(5_000).then(() => {
      throw new Error('Backend process did not exit after forced termination.');
    }),
  ]);
}

async function assertOwnerLogin(portNumber: number, email: string, password: string): Promise<void> {
  const loginResponse = await fetch(`http://127.0.0.1:${portNumber}/api/v1/auth/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-gaia-client': 'gaia-web',
    },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(loginResponse.status, 200);
  const login = await loginResponse.json() as {
    session?: { id?: string; clientId?: string };
    csrfToken?: string;
    access_token?: string;
    refresh_token?: string;
  };
  assert.ok(login.session?.id);
  assert.equal(login.session?.clientId, 'gaia-web');
  assert.ok(login.csrfToken);
  assert.equal(login.access_token, undefined);
  assert.equal(login.refresh_token, undefined);

  const responseHeaders = loginResponse.headers as Headers & {
    getSetCookie?: () => string[];
  };
  const setCookies = responseHeaders.getSetCookie?.()
    ?? [loginResponse.headers.get('set-cookie') ?? ''];
  const cookieHeader = setCookies
    .map(setCookie => setCookie.split(';', 1)[0])
    .filter(Boolean)
    .join('; ');
  assert.match(cookieHeader, /(?:^|; )gaia_access=/);
  assert.match(cookieHeader, /(?:^|; )gaia_refresh=/);

  const userResponse = await fetch(`http://127.0.0.1:${portNumber}/api/v1/users/me`, {
    headers: { cookie: cookieHeader },
  });
  assert.equal(userResponse.status, 200);
  const user = await userResponse.json() as { role?: string };
  assert.equal(user.role, 'owner');
}

function inspectBootstrap(databaseFilename: string): {
  completedAt: string | null;
  ownerCount: number;
  recoveryAuditCount: number;
} {
  const script = `
    const Database = require('better-sqlite3');
    const database = new Database(process.argv[1], { readonly: true });
    try {
      const bootstrap = database.prepare('SELECT completedAt FROM owner_bootstrap WHERE id = ?').get('primary');
      const owners = database.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'owner'").get();
      const recoveryAudits = database.prepare("SELECT COUNT(*) AS count FROM security_events WHERE eventType = 'owner_break_glass_recovered'").get();
      process.stdout.write(JSON.stringify({
        completedAt: bootstrap.completedAt,
        ownerCount: owners.count,
        recoveryAuditCount: recoveryAudits.count,
      }));
    } finally {
      database.close();
    }
  `;
  return runDatabaseAuthorityScript(databaseFilename, script) as {
    completedAt: string | null;
    ownerCount: number;
    recoveryAuditCount: number;
  };
}

function removeOwnersOutOfBand(databaseFilename: string): void {
  const script = `
    const Database = require('better-sqlite3');
    const database = new Database(process.argv[1]);
    try {
      database.pragma('foreign_keys = ON');
      database.prepare("DELETE FROM users WHERE role = 'owner'").run();
      process.stdout.write('{}');
    } finally {
      database.close();
    }
  `;
  runDatabaseAuthorityScript(databaseFilename, script);
}

function runDatabaseAuthorityScript(databaseFilename: string, script: string): unknown {
  const result = spawnSync(process.execPath, ['-e', script, databaseFilename], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.status !== 0) {
    throw new Error(`Offline database authority failed.\n${sanitizeOutput(result.stdout, result.stderr)}`);
  }
  return JSON.parse(result.stdout);
}

async function findAvailablePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not allocate an acceptance port.'));
        return;
      }
      server.close(error => error ? reject(error) : resolvePort(address.port));
    });
  });
}

function sanitizeOutput(...values: Array<string | null | undefined>): string {
  return values.join('').slice(-8_000);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolveDelay => setTimeout(resolveDelay, milliseconds));
}

async function removeAcceptanceDirectory(directory: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await rm(directory, { recursive: true, force: true });
      return;
    } catch (error) {
      lastError = error;
      await delay(250);
    }
  }
  if ((lastError as NodeJS.ErrnoException | undefined)?.code === 'EBUSY') {
    scheduleDeferredCleanup(directory);
    return;
  }
  throw lastError;
}

function scheduleDeferredCleanup(directory: string): void {
  const resolvedDirectory = resolve(directory);
  const resolvedTempDirectory = resolve(tmpdir());
  if (!resolvedDirectory.startsWith(`${resolvedTempDirectory}\\gaia-owner-bootstrap-`)) {
    throw new Error('Refusing to defer cleanup outside the owner-bootstrap acceptance directory.');
  }

  const script = `
    const { rm } = require('node:fs/promises');
    const directory = process.argv[1];
    const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
    (async () => {
      for (let attempt = 0; attempt < 120; attempt += 1) {
        try {
          await rm(directory, { recursive: true, force: true });
          return;
        } catch {
          await wait(500);
        }
      }
    })();
  `;
  const cleanup = spawn(process.execPath, ['-e', script, resolvedDirectory], {
    cwd: repositoryRoot,
    detached: true,
    stdio: 'ignore',
  });
  cleanup.unref();
}
