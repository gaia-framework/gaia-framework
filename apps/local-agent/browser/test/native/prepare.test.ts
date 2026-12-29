import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../native/prepare.ts', import.meta.url));

test('the optional Chrome build is self-contained and separate from manual sharing', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-extension-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const out = join(directory, 'Chat extension');
  execFileSync(process.execPath, [cli, out]);

  const files = [
    'access.js',
    'approval.html',
    'approval.js',
    'capture.html',
    'capture.js',
    'chat.js',
    'groups.js',
    'icon128.png',
    'icon16.png',
    'icon32.png',
    'icon48.png',
    'manifest.json',
    'options.css',
    'options.html',
    'options.js',
    'page.js',
    'share.js',
  ];
  assert.deepEqual((await readdir(out)).sort(), files);
  const manual = JSON.parse(
    await readFile(new URL('../../extension/manifest.json', import.meta.url), 'utf8'),
  );
  assert.equal(manual.permissions.includes('debugger'), false);
  assert.equal(manual.optional_host_permissions, undefined);
  const data = await readFile(join(out, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(data);
  assert.deepEqual(manifest.permissions, [...manual.permissions, 'debugger', 'storage', 'alarms']);
  assert.deepEqual(manifest.optional_host_permissions, ['https://*/*', 'http://127.0.0.1/*']);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.content_scripts, undefined);
  assert.equal(manifest.options_page, 'options.html');
  assert.equal(manifest.background.service_worker, 'share.js');

  const retry = spawnSync(process.execPath, [cli, out]);
  assert.equal(retry.status, 1);
  assert.match(retry.stderr.toString(), /existing path was left untouched/);
  assert.equal(await readFile(join(out, 'manifest.json'), 'utf8'), data);
});

test('the toolbar build compiles only the manual sharing package without chat permissions', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-toolbar-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const out = join(directory, 'Toolbar extension');
  execFileSync(process.execPath, [cli, '--toolbar', out]);

  const files = (await readdir(out)).sort();
  assert.deepEqual(files, [
    'access.js',
    'capture.html',
    'capture.js',
    'chat.js',
    'groups.js',
    'manifest.json',
    'page.js',
    'share.js',
  ]);
  const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'));
  assert.equal(manifest.permissions.includes('debugger'), false);
  assert.equal(manifest.optional_host_permissions, undefined);
  assert.equal(manifest.options_page, undefined);
  const script = await readFile(join(out, manifest.background.service_worker), 'utf8');
  assert.match(script, /from ['"]\.\/groups\.js['"]/);
  assert.doesNotMatch(script, /\.ts['"]/);

  const retry = spawnSync(process.execPath, [cli, '--toolbar', out]);
  assert.equal(retry.status, 1);
  assert.match(retry.stderr.toString(), /existing path was left untouched/);
});
