import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import test, { type TestContext } from 'node:test';

const execute = promisify(execFile);
async function docker(...args: string[]): Promise<string> {
  const { stdout, stderr } = await execute('docker', args, { timeout: 90_000, maxBuffer: 4 * 1024 * 1024 });
  return (args[0] === 'logs' ? stdout + stderr : stdout).trim();
}

const images = process.argv.slice(2);
assert.equal(images.length, 3, 'Pass the frontend, admin and docs image names, in that order.');
const prefix = `gaia-web-test-${randomUUID()}`;
const directory = await mkdtemp(join(tmpdir(), 'gaia-web-test-'));
const containers: string[] = [];
const volumes: string[] = [];
const results: Record<string, unknown>[] = [];
let networkCreated = false;

// An isolated, provider-free upstream verifies the actual NGINX transport.
const upstream = String.raw`
const http = require('node:http');
const { createHash } = require('node:crypto');
const server = http.createServer(async (req, res) => {
  let bytes = 0;
  const hash = createHash('sha256');
  for await (const chunk of req) { bytes += chunk.length; hash.update(chunk); }
  res.writeHead(req.url.includes('unauthorized') ? 401 : 200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ url: req.url, method: req.method, bytes, sha256: hash.digest('hex'),
    authorization: req.headers.authorization, cookie: req.headers.cookie,
    forwardedProto: req.headers['x-forwarded-proto'] }));
});
server.on('upgrade', (req, socket) => {
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] +
    '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  const message = Buffer.from('upgraded:' + req.url);
  socket.write(Buffer.concat([Buffer.from([0x81, message.length]), message]));
  socket.on('data', () => { socket.end(Buffer.from([0x88, 0])); });
  socket.on('error', () => {});
});
server.listen(3001, '0.0.0.0');
`;

async function response(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
}

async function waitReady(url: string): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt++) {
    try { if ((await response(url)).ok) return; } catch { /* Startup is asynchronous. */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Container did not become ready: ${url}`);
}

async function websocket(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const timeout = setTimeout(() => { socket.close(); reject(new Error('WebSocket upgrade timed out')); }, 10_000);
    socket.addEventListener('message', event => {
      clearTimeout(timeout);
      resolve(String(event.data));
      socket.close();
    }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('WebSocket upgrade failed')); }, { once: true });
  });
}

async function verifyContainer(image: string, kind: string, mode: 'default' | 'restricted' | 'readonly-packaged'): Promise<void> {
  const name = `${prefix}-${kind}-${mode}`;
  const restricted = mode !== 'default';
  const configuredUser = await docker('image', 'inspect', image, '--format', '{{.Config.User}}');
  const imageId = await docker('image', 'inspect', image, '--format', '{{.Id}}');
  assert.equal(configuredUser, '101:101');
  const port = restricted ? '8080' : '80';
  const options = restricted ? ['--sysctl', 'net.ipv4.ip_unprivileged_port_start=1024',
    '--cap-drop=ALL', '--security-opt=no-new-privileges:true', '--env', 'NGINX_HTTP_PORT=8080',
    '--env', 'ENABLE_SSH=true'] : [];
  if (mode === 'readonly-packaged') options.push('--read-only', '--tmpfs', '/var/cache/nginx:uid=101,gid=101,mode=0700');
  containers.push(name);
  await docker('run', '--detach', '--name', name, '--network', prefix,
    '--publish', `127.0.0.1::${port}`, ...options,
    '--env', 'SERVER_NAME=localhost', '--env', 'API_URL=http://upstream:3001',
    '--env', 'VITE_API_BASE_URL=https://api.validation.invalid', '--env', 'VITE_API_BASE_PATH=/api/v1',
    '--env', 'VITE_GAIA_AUTH_PASSKEY_ENABLED=true', '--env', 'VITE_GAIA_AUTH_TOTP_ENABLED=true',
    '--env', 'VITE_GAIA_AUTH_ENTRA_SSO_LOGOUT_ENABLED=true',
    '--env', 'VITE_GAIA_CODE_PREVIEW=true', '--env', 'VITE_GAIA_CODE_ORIGIN=https://code.validation.invalid',
    '--env', 'VITE_GAIA_ENVIRONMENT=container-test', imageId);
  const binding = await docker('port', name, `${port}/tcp`);
  assert.match(binding, /^127\.0\.0\.1:\d+$/);
  const base = `http://${binding}`;
  await waitReady(`${base}/${kind === 'docs' ? '' : 'health'}`);
  const identity = await docker('exec', name, 'id', '-u');
  assert.equal(identity, '101');
  const processStatus = await docker('exec', name, 'sh', '-c',
    'for p in /proc/[0-9]*/status; do if grep -q "^Name:.*nginx" "$p"; then grep -E "^(Name|Uid|Gid|CapEff):" "$p"; fi; done');
  assert.match(processStatus, /Name:\s+nginx/);
  for (const line of processStatus.split('\n').filter(line => line.startsWith('Uid:'))) {
    assert.match(line, /^Uid:\s+101\s+101\s+101\s+101$/);
  }
  for (const line of processStatus.split('\n').filter(line => line.startsWith('CapEff:'))) {
    assert.match(line, /^CapEff:\s+0+$/);
  }
  const permissions = await docker('exec', name, 'sh', '-c',
    'test ! -w /etc/nginx/nginx.conf && test ! -w /usr/sbin/nginx && test ! -w /usr/share/nginx/html/index.html && test ! -w /start.sh; test $? -eq 0 || exit 1; test -w /var/cache/nginx');
  assert.equal(permissions, '');
  await docker('exec', name, 'nginx', '-t');
  const { index, html, assets } = await verifyAssets(base);
  if (kind === 'docs') {
    await verifyDocs(base);
    await docker('exec', name, 'sh', '-c',
      'if [ -f /proc/net/if_inet6 ]; then wget -q -O /dev/null "http://[::1]:$NGINX_HTTP_PORT/"; fi');
  } else {
    await verifyWebApp(base, kind, html, index, assets);
  }
  await verifyRestart(name, base, port);
  results.push({ kind, mode, restricted, image, imageId, configuredUser, identity, processStatus, assetCount: assets.length, passed: true });
  console.log(`PASS ${kind} (${mode})`);
}

async function verifyAssets(base: string): Promise<{ index: Response; html: string; assets: string[] }> {
  const index = await response(`${base}/`);
  assert.equal(index.status, 200);
  const html = await index.text();
  assert.match(html, /<html/i);
  const assets = [...html.matchAll(/(?:src|href)="([^"?#]+\.(?:js|css))(?:[?#][^"]*)?"/g)]
    .map(match => match[1]).filter(path => !path.startsWith('http'));
  assert.ok(assets.length > 0, 'Built application assets must be present');
  for (const asset of assets) {
    const resource = await response(new URL(asset, `${base}/`).href);
    assert.equal(resource.status, 200, asset);
    assert.doesNotMatch(resource.headers.get('content-type') ?? '', /text\/html/);
    assert.ok((await resource.arrayBuffer()).byteLength > 0);
  }
  return { index, html, assets };
}

async function verifyDocs(base: string): Promise<void> {
  const redirect = await response(`${base}/docs/category/getting-started`, { redirect: 'manual' });
  assert.equal(redirect.status, 301);
  assert.equal(redirect.headers.get('location'), '/docs/category/getting-started/');
  const page = await response(`${base}/docs/category/getting-started/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Getting Started/);
}

async function verifyWebApp(base: string, kind: string, html: string, index: Response, assets: string[]): Promise<void> {
  assert.equal(await (await response(`${base}/health`)).text(), 'OK\n');
  // Check a file copied from public/ as well as the assets generated by Vite.
  const manifest = await response(`${base}/manifest.json`);
  assert.equal(manifest.status, 200);
  assert.ok((await manifest.json()).icons.length > 0);
  const deepLink = await response(`${base}/${kind === 'frontend' ? 'conversations/example' : 'users/example'}`);
  assert.equal(await deepLink.text(), html);
  const env = await response(`${base}/env-config.js`);
  const browserConfig = await env.text();
  assert.match(browserConfig, /https:\/\/api\.validation\.invalid/);
  assert.match(browserConfig, /VITE_GAIA_AUTH_PASSKEY_ENABLED:\s*"true"/);
  assert.match(browserConfig, /VITE_GAIA_AUTH_TOTP_ENABLED:\s*"true"/);
  if (kind === 'frontend') {
    assert.match(browserConfig, /VITE_GAIA_CODE_PREVIEW:\s*"true"/);
    assert.match(browserConfig, /VITE_GAIA_CODE_ORIGIN:\s*"https:\/\/code\.validation\.invalid"/);
  }
  assert.match(browserConfig, /VITE_GAIA_AUTH_ENTRA_SSO_LOGOUT_ENABLED:\s*"true"/);
  const headers = { authorization: 'Bearer fixture-only', cookie: 'fixture=only' };
  const api = await response(`${base}/api/v1/container-test?keep=query`, { headers });
  const echoed = await api.json();
  assert.equal(echoed.url, '/api/v1/container-test?keep=query');
  assert.equal(echoed.authorization, headers.authorization);
  assert.equal(echoed.cookie, headers.cookie);
  assert.equal(echoed.forwardedProto, 'http');
  assert.equal((await response(`${base}/api/unauthorized`)).status, 401);
  const body = 'x'.repeat(kind === 'frontend' ? 2 * 1024 * 1024 : 64 * 1024);
  const upload = await response(`${base}/api/v1/container-test`, { method: 'POST', body });
  assert.equal(upload.status, 200);
  const uploaded = await upload.json();
  assert.equal(uploaded.bytes, body.length);
  assert.equal(uploaded.sha256, createHash('sha256').update(body).digest('hex'));
  assert.match(index.headers.get('content-security-policy') ?? '', /frame-ancestors 'self'/);
  assert.equal(index.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
  assert.equal((await response(`${base}/.git/config`)).status, 403);
  if (kind === 'frontend') await verifyFrontendRoutes(base, env, index, assets);
}

async function verifyFrontendRoutes(base: string, env: Response, index: Response, assets: string[]): Promise<void> {
  const pairing = await response(`${base}/code?pair=window`);
  assert.equal(pairing.headers.get('cross-origin-opener-policy'), 'unsafe-none');
  for (const path of ['/code', '/code?pair=window&extra=1', '/other?pair=window']) {
    const regular = await response(base + path);
    assert.equal(regular.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
  }
  for (const path of ['apple-app-site-association', 'assetlinks.json', 'oauth-authorization-server', 'jwks.json']) {
    const discovery = await response(`${base}/.well-known/${path}`);
    assert.equal((await discovery.json()).url, `/.well-known/${path}`);
  }
  for (const path of ['/live?fixture=1', '/realtime/session?fixture=2']) {
    assert.equal(await websocket(`${base.replace('http:', 'ws:')}${path}`), `upgraded:${path}`);
  }
  assert.equal(env.headers.get('cache-control'), 'no-store');
  assert.equal(index.headers.get('cache-control'), 'no-cache');
  const cssAsset = assets.find(asset => asset.endsWith('.css'));
  assert.ok(cssAsset);
  const compressed = await response(new URL(cssAsset, `${base}/`).href, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(compressed.headers.get('content-encoding'), 'gzip');
  assert.match(compressed.headers.get('cache-control') ?? '', /immutable/);
}

async function verifyRestart(name: string, base: string, port: string): Promise<void> {
  // Reload, stop/start and re-generation exercise writable files and signals.
  await docker('exec', name, 'nginx', '-s', 'reload');
  await waitReady(`${base}/`);
  await docker('stop', '--time', '10', name);
  assert.equal(await docker('inspect', name, '--format', '{{.State.ExitCode}}'), '0');
  await docker('start', name);
  const restartedBinding = await docker('port', name, `${port}/tcp`);
  await waitReady(`http://${restartedBinding}/`);
  const logs = await docker('logs', name);
  assert.doesNotMatch(logs, /\[(?:emerg|alert)\]|Permission denied|Read-only file system/i);
}

async function verifyMountedSettings(image: string, kind: string, mode: 'readonly' | 'writable' | 'directory' | 'readonly-root'): Promise<void> {
  const readOnly = mode !== 'writable';
  const name = `${prefix}-${kind}-${mode}`;
  const siteDirectory = join(directory, `${kind}-${mode}`);
  await mkdir(siteDirectory);
  await chmod(siteDirectory, 0o755); // UID 101 must traverse directory mounts even under umask 077.
  const siteFile = join(siteDirectory, 'operator.conf');
  const envFile = join(directory, `${kind}-${mode}.js`);
  const site = 'server { listen 8080; root /usr/share/nginx/html; location = /operator { return 200 "operator site"; } }\n';
  const env = 'window._env_ = { source: "operator" };\n';
  await writeFile(siteFile, site);
  await chmod(siteFile, 0o666); // The container UID must be able to write the writable fixture on Linux.
  const access = readOnly ? ',readonly' : '';
  const siteMount = mode === 'directory'
    ? `type=bind,source=${siteDirectory},target=/etc/nginx/conf.d,readonly`
    : `type=bind,source=${siteFile},target=/etc/nginx/conf.d/default.conf${access}`;
  const mounts = ['--mount', siteMount];
  if (mode === 'readonly-root') {
    mounts.push('--read-only', '--tmpfs', '/var/cache/nginx:uid=101,gid=101,mode=0700');
  }
  if (kind !== 'docs') {
    await writeFile(envFile, env);
    await chmod(envFile, 0o666);
    mounts.push('--mount', `type=bind,source=${envFile},target=/usr/share/nginx/html/env-config.js${access}`);
  }
  containers.push(name);
  await docker('run', '--detach', '--name', name, '--network', prefix, '--publish', '127.0.0.1::8080',
    ...mounts, '--env', 'NGINX_HTTP_PORT=8080', '--env', 'SERVER_NAME=localhost',
    '--env', 'API_URL=http://upstream:3001', '--env', 'VITE_API_BASE_URL=https://generated.example.test', image);
  const keepSite = kind === 'docs' || readOnly;
  for (let startup = 0; startup < 2; startup++) {
    if (startup === 1) await docker('restart', name);
    const base = `http://${await docker('port', name, '8080/tcp')}`;
    const path = keepSite ? '/operator' : '/health';
    await waitReady(`${base}${path}`);
    assert.equal(await (await response(`${base}${path}`)).text(), keepSite ? 'operator site' : 'OK\n');
    const actualSite = await readFile(siteFile, 'utf8');
    if (keepSite) assert.equal(actualSite, site);
    else assert.match(actualSite, /proxy_pass\s+http:\/\/upstream:3001/);
    if (kind !== 'docs') {
      const browserConfig = await (await response(`${base}/env-config.js`)).text();
      assert.equal(browserConfig, await readFile(envFile, 'utf8'));
      if (readOnly) assert.equal(browserConfig, env);
      else assert.match(browserConfig, /https:\/\/generated\.example\.test/);
    }
  }
  await docker('stop', name);
}

async function verifyGeneratedFileMounts(context: TestContext, image: string, kind: string): Promise<void> {
  const volume = `${prefix}-${kind}-generated-files`;
  await docker('volume', 'create', volume);
  volumes.push(volume);
  const browserFile = '/usr/share/nginx/html/env-config.js';
  const proxyFile = '/etc/nginx/conf.d/default.conf';
  const oldBrowser = 'https://previous.example.test';
  const currentBrowser = 'https://current.example.test';
  const oldProxy = 'http://upstream:3001';
  const currentProxy = 'http://upstream:3002';
  const variables = '${SERVER_NAME} ${API_URL} ${API_ORIGIN} ${NGINX_HTTP_PORT}';
  const environment = (browser: string, proxy: string) => [
    '--env', 'SERVER_NAME=localhost', '--env', 'NGINX_HTTP_PORT=8080',
    '--env', `VITE_API_BASE_URL=${browser}`, '--env', `API_URL=${proxy}`, '--env', `API_ORIGIN=${proxy}`,
  ];
  // Seed Linux-owned files in the daemon even when the test runs on Windows.
  await docker('run', '--rm', '--network', 'none', '--user', '0:0',
    '--mount', `type=volume,source=${volume},target=/fixture`, ...environment(oldBrowser, oldProxy),
    '--entrypoint', 'sh', image, '-ec',
    'umask 022; /usr/local/bin/render-web-config "$1"; cp -L "$2" "$3" /fixture/', 'sh', variables, browserFile, proxyFile);
  const mount = (file: string, readOnly = false) =>
    `type=volume,source=${volume},volume-subpath=${basename(file)},target=${file}${readOnly ? ',readonly' : ''}`;

  const cases = [
    { name: 'browser-changed', file: browserFile, browser: currentBrowser },
    { name: 'browser-matching', file: browserFile, browser: oldBrowser },
    { name: 'browser-override', file: browserFile, browser: currentBrowser, readOnly: true, expectedBrowser: oldBrowser },
    { name: 'proxy-matching', file: proxyFile, browser: currentBrowser },
    { name: 'proxy-override', file: proxyFile, browser: currentBrowser, readOnly: true, proxy: currentProxy },
  ];
  for (const { name: scenario, file, browser, readOnly = false, proxy = oldProxy, expectedBrowser = browser } of cases) {
    await context.test(scenario, async () => {
      const name = `${volume}-${scenario}`;
      containers.push(name);
      await docker('run', '--detach', '--name', name, '--network', prefix, '--publish', '127.0.0.1::8080',
        '--mount', mount(file, readOnly), ...environment(browser, proxy), image);
      const base = `http://${await docker('port', name, '8080/tcp')}`;
      await waitReady(`${base}/health`);
      assert.equal(await docker('exec', name, 'stat', '-Lc', '%u:%a', file), '0:644');
      const config = await response(`${base}/env-config.js`);
      assert.equal(config.status, 200);
      assert.ok((await config.text()).includes(`VITE_API_BASE_URL: "${expectedBrowser}"`));
      const probe = '/api/v1/generated-file-probe';
      assert.equal((await (await response(base + probe)).json()).url, probe);
      await docker('stop', name);
    });
  }
  await context.test('proxy-changed', async () => {
    await assert.rejects(
      docker('run', '--rm', '--network', 'none', '--mount', mount(proxyFile), ...environment(currentBrowser, currentProxy), image),
      /Cannot update .*default\.conf/,
    );
  });
}

async function createLegacyWebVolume(image: string, volume: string, oldApi: string): Promise<string> {
  await docker('volume', 'create', volume);
  volumes.push(volume);
  const mount = `type=volume,source=${volume},target=/usr/share/nginx/html`;
  // Reproduce the former root entrypoint, including its ordinary root-owned 0644 output.
  await docker('run', '--rm', '--network', 'none', '--user', '0:0', '--mount', mount,
    '--env', `VITE_API_BASE_URL=${oldApi}`, '--entrypoint', 'sh', image, '-ec',
    'cd /usr/share/nginx/html && rm env-config.js && umask 022 && envsubst < env-config.template.js > env-config.js');

  return mount;
}

async function verifyPersistedWebRoot(image: string, kind: string): Promise<void> {
  const volume = `${prefix}-${kind}-legacy-web`;
  const oldApi = 'https://before-upgrade.example.test';
  const currentApi = 'https://after-upgrade.example.test';
  const mount = await createLegacyWebVolume(image, volume, oldApi);
  for (const readOnly of [false, true]) {
    const name = `${volume}-${readOnly ? 'ro' : 'rw'}`;
    containers.push(name);
    await docker('run', '--detach', '--name', name, '--network', prefix, '--publish', '127.0.0.1::8080',
      '--mount', mount + (readOnly ? ',readonly' : ''), '--env', 'NGINX_HTTP_PORT=8080',
      '--env', 'SERVER_NAME=localhost', '--env', 'API_URL=http://upstream:3001',
      '--env', `VITE_API_BASE_URL=${currentApi}`, image);
    const base = `http://${await docker('port', name, '8080/tcp')}`;
    await waitReady(`${base}/health`);
    const config = await response(`${base}/env-config.js`);
    assert.equal(config.status, 200);
    assert.ok((await config.text()).includes(`VITE_API_BASE_URL: "${readOnly ? oldApi : currentApi}"`));
    const legacyConfig = '/usr/share/nginx/html/env-config.js';
    assert.equal(await docker('exec', name, 'stat', '-c', '%u:%a', legacyConfig), '0:644');
    assert.ok((await docker('exec', name, 'cat', legacyConfig)).includes(oldApi));
    await docker('stop', name);
  }
}

async function verifyPersistedProxyConfig(image: string, kind: string): Promise<void> {
  const volume = `${prefix}-${kind}-legacy-proxy`;
  await docker('volume', 'create', volume);
  volumes.push(volume);
  const mount = `type=volume,source=${volume},target=/etc/nginx/conf.d`;
  const variables = '${SERVER_NAME} ${API_URL} ${API_ORIGIN} ${NGINX_HTTP_PORT}';
  const oldApi = 'http://previous.example.test:3001';
  const render = (api: string) => ['--env', 'SERVER_NAME=localhost', '--env', 'NGINX_HTTP_PORT=8080',
    '--env', `API_URL=${api}`, '--env', `API_ORIGIN=${api}`];
  await docker('run', '--rm', '--network', 'none', '--user', '0:0', '--mount', mount,
    ...render(oldApi), '--env', 'GAIA_BROWSER_CONFIG_ROOT=/usr/share/nginx/html', '--entrypoint', 'sh', image, '-ec',
    'cd /etc/nginx/conf.d && rm default.conf && umask 022 && envsubst "$1" < frontend.conf.template > default.conf',
    'sh', variables + ' ${GAIA_BROWSER_CONFIG_ROOT}');
  const invoke = (api: string, ...options: string[]) => docker('run', '--rm', '--network', 'none', '--mount', mount,
    ...render(api), ...options, '--entrypoint', '/usr/local/bin/render-web-config', image, variables);
  await invoke(oldApi);
  await assert.rejects(invoke('http://current.example.test:3001'), /Cannot update .*default\.conf/);

  // A legacy site can match its rendered template and still serve stale browser
  // settings because it always reads env-config.js from the static directory.
  await docker('run', '--rm', '--network', 'none', '--user', '0:0', '--mount', mount,
    '--entrypoint', 'sh', image, '-ec',
    'cd /etc/nginx/conf.d && echo "server { listen 80; root /usr/share/nginx/html; }" > frontend.conf.template && cp frontend.conf.template default.conf');
  const legacyWeb = await createLegacyWebVolume(image, volume + '-web', 'https://previous.example.test');
  const changedBrowserSettings = ['--mount', legacyWeb, '--env', 'VITE_API_BASE_URL=https://current.example.test'];
  await assert.rejects(invoke(oldApi, ...changedBrowserSettings), /Cannot serve refreshed env-config\.js/);

  // A standalone Vite build may contain only the template. With legacy routing
  // it would pass health checks while the browser receives 404 for its settings.
  await docker('run', '--rm', '--network', 'none', '--user', '0:0', '--mount', legacyWeb,
    '--entrypoint', 'rm', image, '/usr/share/nginx/html/env-config.js');
  await assert.rejects(invoke(oldApi, ...changedBrowserSettings), /Cannot serve refreshed env-config\.js/);

  // A complete operator-owned site supplies its own routing.
  await docker('run', '--rm', '--network', 'none', '--user', '0:0', '--mount', mount,
    '--entrypoint', 'rm', image, '/etc/nginx/conf.d/frontend.conf.template');
  await invoke(oldApi, ...changedBrowserSettings);
}

async function verifyReadOnlyFrontendBuild(image: string): Promise<void> {
  const site = join(directory, 'built-frontend');
  await mkdir(site);
  await chmod(site, 0o755);
  const source = `${prefix}-frontend-build`;
  containers.push(source);
  await docker('create', '--name', source, image);
  await docker('cp', `${source}:/usr/share/nginx/html/.`, site);
  // The image supplies this runtime configuration link. The standalone Vite build ships only the template.
  await rm(join(site, 'env-config.js'));

  for (const mode of ['default', 'configured', 'image-template', 'pre-rendered']) {
    const api = mode === 'default' ? '' : 'https://readonly.example.test';
    const operatorApi = 'https://operator.example.test';
    if (mode === 'image-template') await rm(join(site, 'env-config.template.js'));
    if (mode === 'pre-rendered') {
      await writeFile(join(site, 'env-config.js'), `window._env_ = { VITE_API_BASE_URL: "${operatorApi}" };`);
      await chmod(join(site, 'env-config.js'), 0o644);
    }
    const name = `${prefix}-readonly-build-${mode}`;
    containers.push(name);
    await docker('run', '--detach', '--name', name, '--network', prefix, '--publish', '127.0.0.1::8080',
      '--cap-drop=ALL', '--security-opt=no-new-privileges:true', '--env', 'NGINX_HTTP_PORT=8080',
      '--env', 'SERVER_NAME=localhost', '--env', 'API_URL=http://upstream:3001',
      '--env', `VITE_API_BASE_URL=${api}`, '--mount', `type=bind,source=${site},target=/usr/share/nginx/html,readonly`, image);
    const base = `http://${await docker('port', name, '8080/tcp')}`;
    await waitReady(`${base}/health`);
    await verifyAssets(base);
    const config = await response(`${base}/env-config.js`);
    assert.equal(config.status, 200);
    assert.match(config.headers.get('content-type') ?? '', /javascript/);
    assert.equal(config.headers.get('cache-control'), 'no-store');
    const expectedApi = mode === 'pre-rendered' ? operatorApi : api;
    assert.ok((await config.text()).includes(`VITE_API_BASE_URL: "${expectedApi}"`));
    const upstreamResponse = await response(`${base}/api/v1/readonly-build?source=test`);
    assert.equal((await upstreamResponse.json()).url, '/api/v1/readonly-build?source=test');
    if (mode !== 'pre-rendered') {
      await docker('exec', name, 'test', '!', '-e', '/usr/share/nginx/html/env-config.js');
    }
    await docker('stop', name);
  }
}

await test('production web image compatibility', async (context) => {
  // Each scenario gets its own deadline, including when earlier images run slowly.
  const testCase = (name: string, run: (testContext: TestContext) => Promise<void>) =>
    context.test(name, { timeout: 300_000 }, run);
  try {
    await writeFile(join(directory, 'upstream.cjs'), upstream);
    await chmod(join(directory, 'upstream.cjs'), 0o644);
    const subnet = process.env.GAIA_WEB_TEST_SUBNET;
    await docker('network', 'create', ...(subnet ? ['--subnet', subnet] : []), prefix);
    networkCreated = true;
    const name = `${prefix}-upstream`;
    containers.push(name);
    await docker('run', '--detach', '--name', name, '--network', prefix, '--network-alias', 'upstream',
      '--user', '1000:1000', '--cap-drop=ALL',
      '--mount', `type=bind,source=${join(directory, 'upstream.cjs')},target=/upstream.cjs,readonly`,
      'node:24.23.0-alpine', 'node', '/upstream.cjs');
    for (const [index, kind] of ['frontend', 'admin', 'docs'].entries()) {
      await testCase(`${kind}: default Docker port 80`, async () => {
        await verifyContainer(images[index], kind, 'default');
      });
      await testCase(`${kind}: restricted port 8080`, async () => {
        await verifyContainer(images[index], kind, 'restricted');
      });
      if (kind !== 'docs') {
        await testCase(`${kind}: handle root-owned browser and proxy file mounts independently`, async (mounts) => {
          await verifyGeneratedFileMounts(mounts, images[index], kind);
        });
        await testCase(`${kind}: upgrade a persisted web root and preserve read-only settings`, async () => {
          await verifyPersistedWebRoot(images[index], kind);
        });
        await testCase(`${kind}: refuse a stale proxy on a legacy configuration volume`, async () => {
          await verifyPersistedProxyConfig(images[index], kind);
        });
        await testCase(`${kind}: packaged site on a read-only root with only the cache writable`, async () => {
          await verifyContainer(images[index], kind, 'readonly-packaged');
        });
      }
      for (const mode of ['readonly', 'writable', 'directory', 'readonly-root'] as const) {
        await testCase(`${kind}: ${mode} operator mounts`, async () => {
          await verifyMountedSettings(images[index], kind, mode);
        });
      }
    }
    await testCase('frontend: read-only compiled site with default and configured browser settings', async () => {
      await verifyReadOnlyFrontendBuild(images[0]);
    });
    console.log(JSON.stringify({ results }, null, 2));
  } catch (error) {
    for (const name of containers) {
      try { console.error(`${name}:\n${await docker('logs', name)}`); } catch { /* A failed create has no log. */ }
    }
    throw error;
  } finally {
    for (const name of containers.reverse()) {
      try { await docker('rm', '--force', name); } catch { /* Only owned names are removed. */ }
    }
    for (const volume of volumes) await docker('volume', 'rm', volume);
    if (networkCreated) await docker('network', 'rm', prefix);
    await rm(directory, { recursive: true, force: true });
  }
});
