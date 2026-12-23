import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

// Keep operator settings from overriding the test installation's env file.
const dockerEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GAIA_|COMPOSE_)/i.test(name)));

test('Compose preserves the derived and explicitly configured public API roots', async t => {
  const host = await mkdtemp(join(tmpdir(), 'gaia-compose-'));
  t.after(() => rm(host, { recursive: true, force: true }));
  const compose = fileURLToPath(new URL('../self-hosted/compose.yaml', import.meta.url));
  const origin = 'https://gaia.example.test';
  const env = {
    ...dockerEnv,
    GAIA_HOST_DIR: host,
    GAIA_API_ORIGIN: origin,
    GAIA_WEB_HOST: 'chat.example.test',
    GAIA_WEBAUTHN_RP_ID: '',
    GAIA_DB_PASSWORD: 'fixture',
    GAIA_DB_ADMIN_PASSWORD: 'fixture',
  };

  for (const publicRoot of [undefined, 'https://media.example.test/api/v1']) {
    await writeFile(join(host, 'backend.env'), publicRoot ? `PUBLIC_API_BASE_URL=${publicRoot}\n` : '');
    const config = execFileSync('docker', ['compose', '-f', compose, 'config', '--format', 'json'], { env, encoding: 'utf8' });
    const backend = JSON.parse(config).services.backend.environment;
    assert.equal(backend.API_BASE_URL, origin);
    assert.equal(backend.WEBAUTHN_RP_ID, env.GAIA_WEB_HOST);
    assert.equal(backend.PUBLIC_API_BASE_URL, publicRoot);
  }
});

test('operators can select either integration or both without exposing the base services', async t => {
  const host = await mkdtemp(join(tmpdir(), 'gaia-addons-'));
  t.after(() => rm(host, { recursive: true, force: true }));
  const envFile = join(host, '.env');
  await writeFile(envFile, [
    `GAIA_HOST_DIR='${host.replaceAll('\\', '/')}'`,
    'GAIA_DB_PASSWORD=fixture', 'GAIA_DB_ADMIN_PASSWORD=fixture',
    'GAIA_MQTT_LAN_IP=127.0.0.1', 'GAIA_BOTS_IMAGE=example/bots:fixture',
    'GAIA_WEB_HOST=chat.example.test', 'GAIA_WEBAUTHN_RP_ID=example.test',
  ].join('\n'));
  await writeFile(join(host, 'backend.env'), '');
  await writeFile(join(host, 'bots.env'), '');
  await mkdir(join(host, 'mqtt'));
  await writeFile(join(host, 'mqtt', 'admin-password'), 'fixture');
  const compose = fileURLToPath(new URL('../self-hosted/compose.yaml', import.meta.url));
  const override = join(host, 'compose.override.yaml');

  for (const addons of [[], ['bots'], ['mqtt'], ['bots', 'mqtt']]) {
    const args = ['compose', '--env-file', envFile, '-f', compose];
    if (addons.length) {
      await writeFile(override, 'include:\n' + addons.map(name => `  - ./addons/${name}.yaml\n`).join(''));
      args.push('-f', override);
    }
    const rendered = execFileSync('docker', [...args, 'config', '--format', 'json'], { env: dockerEnv, encoding: 'utf8' });
    const { services } = JSON.parse(rendered);
    assert.equal(services.backend.environment.WEBAUTHN_RP_ID, 'example.test');
    assert.equal(Boolean(services.mosquitto), addons.includes('mqtt'));
    assert.equal(Boolean(services.bots), addons.includes('bots'));
    for (const name of ['db', 'backend', 'redis']) assert.equal(services[name].ports, undefined);
    if (services.bots) {
      assert.equal(services.bots.environment.GAIA_FRAMEWORK_API_BASE_URL, 'http://backend:3001');
      assert.equal(services.bots.ports, undefined);
    }
    if (services.mosquitto) {
      const [listener] = services.mosquitto.ports;
      assert.equal(listener.host_ip, '127.0.0.1');
      assert.equal(listener.target, 8883);
      assert.equal(services.mosquitto.ports.length, 1);
    }
  }
});

test('the portable recipe takes local images and the stock overlay restores source builds', async t => {
  const host = await mkdtemp(join(tmpdir(), 'gaia-consumer-'));
  t.after(() => rm(host, { recursive: true, force: true }));
  await writeFile(join(host, 'backend.env'), '');
  const env = {
    ...dockerEnv, GAIA_HOST_DIR: host, GAIA_DB_PASSWORD: 'fixture', GAIA_DB_ADMIN_PASSWORD: 'fixture',
    GAIA_FRONTEND_IMAGE: 'consumer-web:fixture', GAIA_BACKEND_IMAGE: 'consumer-app:fixture',
    GAIA_BACKEND_CONFIG_TARGET: '/app/config.production.local.yaml',
  };
  const compose = fileURLToPath(new URL('../self-hosted/compose.yaml', import.meta.url));
  const source = fileURLToPath(new URL('../compose.source.yaml', import.meta.url));
  const services = (...files) => JSON.parse(execFileSync('docker', [
    'compose', '-f', compose, ...files, 'config', '--format', 'json',
  ], { env, encoding: 'utf8' })).services;
  const portable = services();
  assert.equal(portable.backend.image, env.GAIA_BACKEND_IMAGE);
  assert.equal(portable.frontend.image, env.GAIA_FRONTEND_IMAGE);
  assert.equal(portable.backend.pull_policy, 'never');
  assert.equal(portable.frontend.pull_policy, 'never');
  assert.equal(portable.backend.build, undefined);
  assert.equal(portable.frontend.build, undefined);
  assert.ok(portable.backend.volumes.some(v => v.read_only && v.target === env.GAIA_BACKEND_CONFIG_TARGET));
  const stock = services('-f', source);
  assert.equal(stock.backend.build.dockerfile, 'apps/backend/Dockerfile');
  assert.equal(stock.frontend.build.dockerfile, 'apps/frontend/Dockerfile');
});

test('Chromium sandbox is opt-in, backend-only and preserves release settings', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'gaia-browser-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const host = join(dir, 'private install');
  const recipe = join(dir, 'deployment');
  await cp(new URL('../self-hosted/', import.meta.url), recipe, { recursive: true });
  execFileSync(process.execPath, ['init.mts', 'owner@example.test', host], { cwd: recipe });
  const override = join(host, 'compose.override.yaml');
  await writeFile(override, [
    'services:',
    '  backend:',
    '    extends:',
    '      file: ./addons/puppeteer.yaml',
    '      service: backend',
  ].join('\n'));
  const config = (...files) => JSON.parse(execFileSync('docker', [
    'compose', '--env-file', join(host, '.env'), '-f', 'compose.yaml', '-f', 'compose.release.yaml',
    ...files, 'config', '--format', 'json',
  ], { cwd: recipe, env: { ...dockerEnv, GAIA_IMAGE_VERSION: 'test' }, encoding: 'utf8' })).services;
  const stock = config();
  const sandbox = config('-f', override);
  assert.equal(stock.backend.security_opt, undefined);
  assert.equal(stock.backend.environment.GAIA_CONFIG_tools_puppeteer_requireSandbox, undefined);
  await access(join(recipe, 'puppeteer/seccomp.json'));
  await access(join(recipe, 'puppeteer/LICENSE'));
  // Compare a boolean to avoid printing the generated environment on failure.
  stock.backend.cap_drop = ['ALL'];
  stock.backend.security_opt = ['no-new-privileges:true', 'seccomp=./puppeteer/seccomp.json'];
  stock.backend.environment.GAIA_CONFIG_tools_puppeteer_requireSandbox = 'true';
  assert.ok(isDeepStrictEqual(sandbox, stock), 'Unexpected changes to the sandboxed deployment');
});

test('a copied recipe initializes and resolves all runtime files without a checkout', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'gaia-copy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const recipe = join(dir, 'deployment');
  const host = join(dir, 'private');
  await cp(new URL('../self-hosted/', import.meta.url), recipe, { recursive: true });
  execFileSync(process.execPath, ['init.mts', 'owner@example.test', host], { cwd: recipe });
  await mkdir(join(host, 'mqtt', 'tls'), { recursive: true });
  await writeFile(join(host, 'mqtt', 'admin-password'), 'fixture');
  await writeFile(join(host, 'bots.env'), '');
  await writeFile(join(host, 'compose.override.yaml'), 'include:\n  - ./addons/mqtt.yaml\n  - ./addons/bots.yaml\n');
  const config = JSON.parse(execFileSync('docker', [
    'compose', '--env-file', join(host, '.env'), '-f', 'compose.yaml', '-f', join(host, 'compose.override.yaml'),
    'config', '--format', 'json',
  ], {
    cwd: recipe, encoding: 'utf8',
    env: { ...dockerEnv, GAIA_MQTT_LAN_IP: '127.0.0.1', GAIA_BOTS_IMAGE: 'example/bots:fixture' },
  }));
  assert.equal(Object.keys(config.services).length, 6);
  for (const service of Object.values(config.services)) {
    assert.equal(service.build, undefined);
    for (const mount of service.volumes ?? []) {
      if (mount.type === 'bind') await access(mount.source);
    }
  }
});
