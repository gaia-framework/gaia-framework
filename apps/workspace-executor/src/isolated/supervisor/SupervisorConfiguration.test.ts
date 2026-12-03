import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSupervisorConfiguration, parseConfiguration } from './SupervisorConfiguration.js';

test('requires complete private authority and authenticated callback URLs without leaking rejected secrets', () => {
  const config = {
    workspaceId: '5909826e-1941-4f18-80ba-a2d225ef66ce', generation: 1,
    token: 'SECRET_PRIVATE_RUN_TOKEN', refreshToken: 'SECRET_PRIVATE_REFRESH_TOKEN', expiresAt: new Date(Date.now() + 60000).toISOString(),
    httpUrl: 'https://callback.example/api', websocketUrl: 'wss://callback.example/runner'
  };
  assert.deepEqual(parseConfiguration(config), config);
  for (const changed of [{ generation: 0 }, { expiresAt: 'invalid' }, { expiresAt: new Date(0).toISOString() },
  { httpUrl: 'http://callback.example' }, { websocketUrl: 'ws://callback.example' }, { token: '' },
  { websocketUrl: 'wss://user:SECRET@callback.example' }, { privateHostPath: '/host' }]) {
    assert.throws(() => parseConfiguration({ ...config, ...changed }), error => error instanceof Error && !error.message.includes('SECRET'));
  }
});

test('loads only a private regular configuration from an unaliased supervisor directory', { skip: process.platform !== 'linux' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-supervisor-config-'));
  const alias = `${root}-alias`, file = join(root, 'connection.json');
  const config = {
    workspaceId: '5909826e-1941-4f18-80ba-a2d225ef66ce', generation: 1,
    token: 'PRIVATE_RUN_SENTINEL', refreshToken: 'PRIVATE_REFRESH_SENTINEL', expiresAt: new Date(Date.now() + 60000).toISOString(),
    httpUrl: 'https://callback.example/api', websocketUrl: 'wss://callback.example/runner'
  };
  try {
    await writeFile(file, JSON.stringify(config), { mode: 0o600 });
    assert.deepEqual(await loadSupervisorConfiguration(root), config);
    await chmod(file, 0o644);
    await assert.rejects(loadSupervisorConfiguration(root), /configuration is unavailable/);
    await chmod(file, 0o600);
    await chmod(root, 0o755);
    await assert.rejects(loadSupervisorConfiguration(root), /configuration is unavailable/);
    await chmod(root, 0o700);
    await symlink(root, alias, 'dir');
    await assert.rejects(loadSupervisorConfiguration(alias), /configuration is unavailable/);
    await writeFile(join(root, 'other.json'), JSON.stringify(config), { mode: 0o600 });
    await unlink(file);
    await symlink(join(root, 'other.json'), file);
    await assert.rejects(loadSupervisorConfiguration(root), /configuration is unavailable/);
  } finally {
    await rm(alias, { force: true });
    await rm(root, { recursive: true, force: true });
  }
});
