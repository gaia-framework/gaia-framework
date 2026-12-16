import process from 'node:process';
import { Buffer } from 'node:buffer';
import { setTimeout } from 'node:timers';
// Runs only inside the disposable, network-disabled resolver. No repository scripts or rc files.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const run = promisify(execFile);
const registry = 'http://127.0.0.1:4873';
const official = 'https://registry.npmjs.org';
const calls = new Map();
const send = (value) => process.stdout.write(JSON.stringify(value) + '\n');
let id = 0;

// Only the parent can reach npm. It validates every requested path and never forwards headers.
const server = createServer((req, res) => {
  if (req.method !== 'GET' || !req.url || req.url.length > 512) return res.writeHead(403).end();
  calls.set(++id, res);
  send({ id, path: req.url });
});

function respond({ id, data, status }) {
  const res = calls.get(id);
  if (!res) throw new Error('Invalid registry message');
  calls.delete(id);
  res.writeHead(status, {
    'content-type': res.req.url.endsWith('.tgz') ? 'application/octet-stream' : 'application/json',
  });
  const bytes = Buffer.from(data, 'base64');
  // Keep canonical archive endpoints in the same loopback registry for Yarn and pnpm.
  res.end(
    res.req.url.endsWith('.tgz') ? bytes : bytes.toString('utf8').replaceAll(official + '/', registry + '/'),
  );
}

function command(lock) {
  switch (lock) {
    case 'package-lock.json':
      return [
        'package-lock.json',
        '/usr/local/bin/npm',
        'install',
        '--package-lock-only',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--strict-peer-deps',
      ];
    case 'pnpm-lock.yaml':
      return [
        'pnpm-lock.yaml',
        '/usr/local/bin/corepack',
        'pnpm',
        'install',
        '--lockfile-only',
        '--ignore-scripts',
        '--no-frozen-lockfile',
        '--strict-peer-dependencies',
        '--config.manage-package-manager-versions=false',
      ];
    case 'yarn.lock':
      return ['yarn.lock', '/usr/local/bin/corepack', 'yarn', 'install', '--mode=update-lockfile'];
    default:
      throw new Error('Unsupported manager');
  }
}

const permitted =
  /^(?:(?:[\w-][\w.-]*\/){0,4}package\.json|pnpm-workspace\.yaml|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/;

async function resolve({ lock, files }) {
  const [output, manager, ...args] = command(lock);
  const workspace = await mkdtemp(join(tmpdir(), 'gaia-resolver-'));
  process.chdir(workspace);
  for (const [path, content] of Object.entries(files)) {
    if (!permitted.test(path)) throw new Error('Unexpected input');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, { flag: 'wx' });
  }
  // Lock resolution is platform neutral. Skip native optional downloads for the runner's own CPU.
  await writeFile('.yarnrc.yml', 'unsafeHttpWhitelist: ["127.0.0.1"]\nsupportedArchitectures:\n  os: []\n');
  await new Promise((done) => server.listen(4873, '127.0.0.1', done));
  const env = {
    ...process.env,
    npm_config_registry: registry,
    npm_config_ignore_scripts: 'true',
    npm_config_fetch_retries: '0',
    npm_config_update_notifier: 'false',
    YARN_NPM_REGISTRY_SERVER: registry,
    YARN_ENABLE_TELEMETRY: '0',
    YARN_ENABLE_SCRIPTS: '0',
    YARN_ENABLE_HARDENED_MODE: '0',
    YARN_ENABLE_IMMUTABLE_INSTALLS: '0',
    YARN_HTTP_RETRY: '0',
    YARN_IGNORE_PATH: '1',
  };
  const solve = async () => {
    await run(manager, args, { env, timeout: 50000, maxBuffer: 1024 * 1024 });
    const result = await readFile(output, 'utf8');
    return result.replaceAll(registry + '/', official + '/');
  };
  const updated = await solve();
  if (updated !== (await solve())) throw new Error('Unstable lockfile');
  send({ lock: updated });
}

let started = false;
createInterface({ input: process.stdin }).on('line', (line) => {
  if (started) return respond(JSON.parse(line));
  started = true;
  resolve(JSON.parse(line))
    .catch(() => send({ failed: true }))
    .finally(() => {
      server.close();
      process.stdin.destroy();
    });
});

process.stdin.on('end', () => process.exit(1));
setTimeout(() => process.exit(1), 115_000).unref();
