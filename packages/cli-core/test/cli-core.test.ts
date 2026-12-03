import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  CliAuthSession,
  CliProfileStore,
  FileCredentialStore,
  buildBrowserOpenCommand,
  createOneTimeSecretSink,
  createLoopbackCallback,
  createPkcePair,
  normalizeApiUrl,
  resolveCliProfileArgument,
} from '../src/index.js';

const execFileAsync = promisify(execFile);

test('PKCE pairs use valid high-entropy verifier and S256 challenge values', () => {
  const first = createPkcePair();
  const second = createPkcePair();
  assert.match(first.verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.match(first.challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first.verifier, second.verifier);
  assert.notEqual(first.challenge, second.challenge);
});

test('browser launch commands do not invoke a shell', () => {
  assert.deepEqual(buildBrowserOpenCommand('https://gaia.example', 'win32'), {
    file: 'rundll32.exe',
    args: ['url.dll,FileProtocolHandler', 'https://gaia.example'],
  });
  assert.deepEqual(buildBrowserOpenCommand('https://gaia.example', 'darwin'), {
    file: 'open',
    args: ['https://gaia.example'],
  });
  assert.deepEqual(buildBrowserOpenCommand('https://gaia.example', 'linux'), {
    file: 'xdg-open',
    args: ['https://gaia.example'],
  });
});

test('loopback callbacks bind to 127.0.0.1 and accept only the callback path', async () => {
  const callback = await createLoopbackCallback(5_000);
  const url = new URL(callback.redirectUri);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/callback');

  const missing = await fetch(`${url.origin}/not-callback`);
  assert.equal(missing.status, 404);
  const response = await fetch(`${callback.redirectUri}?code=code-1&state=state-1`);
  assert.equal(response.status, 200);
  assert.deepEqual(await callback.result, { code: 'code-1', state: 'state-1' });
});

test('loopback callbacks reject after their bounded timeout', async () => {
  const callback = await createLoopbackCallback(10);
  await assert.rejects(callback.result, /timed out/);
});

test('API roots accept HTTP(S), normalize a trailing slash, and reject other protocols', () => {
  assert.equal(normalizeApiUrl('https://api.gaia.example/v1/'), 'https://api.gaia.example/v1');
  assert.throws(() => normalizeApiUrl('file:///tmp/gaia'), /HTTP or HTTPS/);
  assert.throws(() => normalizeApiUrl('https://user:secret@api.gaia.example/v1'), /cannot contain credentials/);
  assert.throws(() => normalizeApiUrl('https://api.gaia.example/v1?tenant=one'), /cannot contain credentials/);
  assert.throws(() => normalizeApiUrl('https://api.gaia.example/v1#fragment'), /cannot contain credentials/);
});

test('profile arguments support Commander syntax without reading subcommand arguments', () => {
  assert.equal(resolveCliProfileArgument(['node', 'gaia', '--profile', 'production', 'runs']), 'production');
  assert.equal(resolveCliProfileArgument(['node', 'gaia', '--profile=production', 'runs']), 'production');
  assert.equal(resolveCliProfileArgument(['node', 'gaia', '--', '--profile', 'ignored']), undefined);
  assert.equal(resolveCliProfileArgument(['node', 'gaia', '--profile']), undefined);
});

test('file credential stores isolate profile accounts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-cli-core-'));
  try {
    const store = new FileCredentialStore(join(root, 'sessions.json'));
    await store.set('one', { refreshToken: 'refresh-one' });
    await store.set('two', { refreshToken: 'refresh-two' });
    assert.equal((await store.get('one'))?.refreshToken, 'refresh-one');
    await store.delete('one');
    assert.equal(await store.get('one'), undefined);
    assert.equal((await store.get('two'))?.refreshToken, 'refresh-two');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('logout retains the local credential until server revocation succeeds', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-cli-core-'));
  const originalFetch = globalThis.fetch;
  const originalApiUrl = process.env.GAIA_API_URL;
  try {
    process.env.GAIA_API_URL = 'https://api.gaia.example/v1';
    const credentials = new FileCredentialStore(join(root, 'sessions.json'));
    await credentials.set('logout-test', { refreshToken: 'refresh-test' });
    const session = new CliAuthSession(
      new CliProfileStore('admin-cli'),
      credentials,
      { clientId: 'gaia-admin-cli', scope: 'admin_cli' },
      'logout-test',
    );

    globalThis.fetch = async () => new Response(null, { status: 503 });
    await assert.rejects(session.logout(), /credential was retained/);
    assert.equal((await credentials.get('logout-test'))?.refreshToken, 'refresh-test');

    let requestCount = 0;
    globalThis.fetch = async () => {
      requestCount += 1;
      return requestCount === 1
        ? Response.json({ access_token: 'access-test', refresh_token: 'rotated-refresh-test', expires_in: 900 })
        : Response.json({ message: 'Logged out successfully' });
    };
    await session.logout();
    assert.equal(requestCount, 2);
    assert.equal(await credentials.get('logout-test'), undefined);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalApiUrl === undefined) delete process.env.GAIA_API_URL;
    else process.env.GAIA_API_URL = originalApiUrl;
    await rm(root, { recursive: true, force: true });
  }
});

test('logout removes an already-expired refresh credential', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-cli-core-'));
  const originalFetch = globalThis.fetch;
  const originalApiUrl = process.env.GAIA_API_URL;
  try {
    process.env.GAIA_API_URL = 'https://api.gaia.example/v1';
    const credentials = new FileCredentialStore(join(root, 'sessions.json'));
    await credentials.set('expired-test', { refreshToken: 'expired-refresh' });
    const session = new CliAuthSession(
      new CliProfileStore('admin-cli'),
      credentials,
      { clientId: 'gaia-admin-cli', scope: 'admin_cli' },
      'expired-test',
    );
    globalThis.fetch = async () => new Response(null, { status: 401 });
    await session.logout();
    assert.equal(await credentials.get('expired-test'), undefined);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalApiUrl === undefined) delete process.env.GAIA_API_URL;
    else process.env.GAIA_API_URL = originalApiUrl;
    await rm(root, { recursive: true, force: true });
  }
});

test('protected secret files are exclusively reserved before a credential exists', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-cli-secret-'));
  const path = join(root, 'secret.txt');
  try {
    const sink = await createOneTimeSecretSink(path);
    await assert.rejects(createOneTimeSecretSink(path));
    await sink.write('sk-gaia-test');
    assert.equal(await readFile(path, 'utf8'), 'sk-gaia-test\n');
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync('icacls.exe', [path], { windowsHide: true });
      assert.doesNotMatch(stdout, /\(I\)/, 'protected files must not inherit Windows ACL entries');
    } else {
      assert.equal((await stat(path)).mode & 0o777, 0o600);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('aborted protected secret files are removed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-cli-secret-'));
  const path = join(root, 'secret.txt');
  try {
    const sink = await createOneTimeSecretSink(path);
    await sink.abort();
    await assert.rejects(readFile(path));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
