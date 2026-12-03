import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const script = fileURLToPath(new URL('../self-hosted/init.mts', import.meta.url));

test('initializes an independent host once and preserves its keys on retry', async t => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-host-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = join(root, "host's private settings");
  const nodeFlags = process.platform === 'win32' ? [] : ['--import', 'data:text/javascript,process.umask(0o077)'];
  const run = () => execFileSync(process.execPath, [...nodeFlags, script, 'owner@example.test', target], { stdio: 'pipe' });
  run();
  const raw = await readFile(join(target, 'backend.env'), 'utf8');
  const env = parseEnv(raw);
  assert.equal(env.INITIAL_OWNER_EMAIL, 'owner@example.test');
  const privateKey = createPrivateKey(Buffer.from(env.AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64, 'base64'));
  const publicKeys = JSON.parse(env.AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON);
  const publicKey = createPublicKey(Buffer.from(publicKeys[env.AUTH_ACCESS_TOKEN_ACTIVE_KID], 'base64'));
  assert.equal(publicKey.asymmetricKeyDetails.namedCurve, 'prime256v1');
  const message = Buffer.from('GAIA access-token signing test');
  assert.ok(verify('sha256', message, publicKey, sign('sha256', message, privateKey)));
  assert.equal(Buffer.from(env.AUTH_REFRESH_TOKEN_HMAC_KEY, 'base64url').length, 48);
  assert.equal(Buffer.from(env.AUTH_CSRF_HMAC_KEY, 'base64url').length, 48);
  assert.notEqual(env.AUTH_REFRESH_TOKEN_HMAC_KEY, env.AUTH_CSRF_HMAC_KEY);
  assert.equal(env.BLOB_STORAGE_FILESYSTEM_ROOT, '/app/data/blobs');
  const host = await readFile(join(target, '.env'), 'utf8');
  const { GAIA_DB_PASSWORD, GAIA_DB_ADMIN_PASSWORD } = parseEnv(host);
  assert.match(GAIA_DB_PASSWORD, /^[0-9a-f]{64}$/);
  assert.notEqual(GAIA_DB_PASSWORD, GAIA_DB_ADMIN_PASSWORD);
  if (process.platform !== 'win32') {
    assert.equal((await stat(target)).mode & 0o777, 0o700);
    assert.equal((await stat(join(target, 'config.production.local.yaml'))).mode & 0o777, 0o644);
    for (const filename of ['backend.env', '.env']) {
      assert.equal((await stat(join(target, filename))).mode & 0o777, 0o600);
    }
  }
  assert.throws(run, /already exists/);
  assert.equal(await readFile(join(target, 'backend.env'), 'utf8'), raw);
  assert.equal(await readFile(join(target, '.env'), 'utf8'), host);
});

test('rejects malformed or dotenv-unsafe owner addresses before creating a host', async t => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-host-email-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = join(root, 'install');
  for (const email of ['owner@example', 'owner@.test', 'owner@example.', 'owner@@example.test', "o'wner@example.test"]) {
    assert.throws(() => execFileSync(process.execPath, [script, email, target], { stdio: 'pipe' }), /initial-owner-email/);
  }
  await assert.rejects(stat(target), { code: 'ENOENT' });
});

test('an interruption before publication leaves no partial installation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-init-interrupt-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = join(root, 'host');
  const interrupt = `import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    fs.rename = async () => { throw new Error('interrupted before publication'); };
    syncBuiltinESMExports();`;
  const args = [script, 'owner@example.test', target];
  assert.throws(() => execFileSync(process.execPath,
    ['--import', 'data:text/javascript,' + encodeURIComponent(interrupt), ...args], { stdio: 'pipe' }), /interrupted before publication/);
  await assert.rejects(stat(target), { code: 'ENOENT' });
  execFileSync(process.execPath, args);
  assert.ok(parseEnv(await readFile(join(target, '.env'), 'utf8')).GAIA_DB_PASSWORD);
});

test('explicit recovery of an interrupted legacy install preserves keys and operator settings', async t => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-init-resume-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = join(root, 'host');
  const args = ['owner@example.test', target];
  const run = (...flags) => execFileSync(process.execPath, [script, ...(flags.length ? [...flags, target] : args)], { stdio: 'pipe' });
  run();
  const backend = join(target, 'backend.env');
  const original = await readFile(backend, 'utf8');
  const hostEnv = join(target, '.env');
  await rm(hostEnv);
  const yaml = join(target, 'config.production.local.yaml');
  await writeFile(yaml, '# operator settings\n');
  assert.throws(() => run(), /Restore .env from backup/);
  run('--resume');
  assert.equal(await readFile(backend, 'utf8'), original);
  assert.equal(await readFile(yaml, 'utf8'), '# operator settings\n');
  const restored = await readFile(hostEnv, 'utf8');
  assert.ok(parseEnv(restored).GAIA_DB_PASSWORD);
  assert.throws(() => run('--resume'), /already exists/);
  assert.equal(await readFile(hostEnv, 'utf8'), restored);
});

test('initialization requires a dedicated directory and recognizes GAIA settings before recovery', async t => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-host-boundary-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = (...args) => execFileSync(process.execPath, [script, ...args], { cwd: root, stdio: 'pipe' });
  assert.throws(() => run('owner@example.test', '.'), /dedicated host directory/);
  const target = join(root, 'host');
  run('owner@example.test', target);
  await rm(join(target, '.env'));
  await writeFile(join(target, 'backend.env'), 'APP_NAME=another-app\n');
  assert.throws(() => run('--resume', target), /original GAIA backend.env/);
  assert.equal(await readFile(join(target, 'backend.env'), 'utf8'), 'APP_NAME=another-app\n');
  await assert.rejects(stat(join(target, '.env')), { code: 'ENOENT' });
});

test('custom paths through directory aliases retain the chosen path and respect the physical directory boundary', async t => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-host-alias-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const disk = join(root, 'disk');
  const cwd = join(disk, 'work');
  await mkdir(cwd, { recursive: true });
  const alias = join(root, 'mounted-disk');
  await symlink(disk, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const run = (...args) => execFileSync(process.execPath, [script, ...args], { cwd, stdio: 'pipe' });
  assert.throws(() => run('owner@example.test', join(alias, 'work')), /dedicated host directory/);
  const target = join(alias, 'new parent', 'settings');
  run('owner@example.test', target);
  const host = parseEnv(await readFile(join(disk, 'new parent', 'settings', '.env'), 'utf8'));
  assert.equal(host.GAIA_HOST_DIR, target.replaceAll('\\', '/'));
  if (process.platform !== 'win32') {
    await rm(join(target, '.env'));
    await chmod(target, 0o770);
    assert.throws(() => run('--resume', target), /operator-owned directory/);
    await assert.rejects(stat(join(target, '.env')), { code: 'ENOENT' });
  }
});
