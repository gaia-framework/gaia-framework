import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launcherScripts, updateRegistration } from '../../native/launcher.ts';

const entry = new URL('../../native/register.ts', import.meta.url);
const origin = 'chrome-extension://' + 'a'.repeat(32) + '/';

async function fixture(t: TestContext, windows: boolean) {
  const dir = await mkdtemp(join(tmpdir(), 'gaia-registration-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'bridge settings.json');
  const manifest = join(dir, 'host.json');
  const launcher = join(dir, windows ? 'host.cmd' : 'host.sh');
  const config = {
    name: 'fixture',
    description: 'Test registration',
    type: 'stdio' as const,
    path: launcher,
    allowed_origins: [origin],
  };
  const target = fileURLToPath(new URL('host.mjs', entry));
  const command = '"' + process.execPath + '" "' + target + '" "' + file + '"';
  const old = windows ? '@echo off\r\n@' + command + ' %*\r\n' : '#!/bin/sh\nexec ' + command + ' "$@"\n';
  await writeFile(launcher, old, { mode: 0o700 });
  await writeFile(manifest, JSON.stringify(config), { mode: 0o600 });
  return { file, manifest, launcher, config, old };
}

for (const windows of [true, false]) {
  test('upgrades only the host suffix in a matching ' + (windows ? 'Windows' : 'macOS') + ' launcher', async (t) => {
    const { file, manifest, launcher, config, old } = await fixture(t, windows);
    const scripts = launcherScripts(entry.href, file, windows);
    const next = { ...config, allowed_origins: [origin, 'chrome-extension://' + 'b'.repeat(32) + '/'] };
    await updateRegistration(manifest, next, scripts);
    assert.equal(await readFile(launcher, 'utf8'), old.replace('host.mjs"', 'host.ts"'));
    if (process.platform !== 'win32') assert.equal((await stat(launcher)).mode & 0o777, 0o700);
    assert.deepEqual(JSON.parse(await readFile(manifest, 'utf8')), next);

    await updateRegistration(manifest, config, scripts);
    assert.equal(await readFile(launcher, 'utf8'), scripts.current);
    assert.deepEqual(JSON.parse(await readFile(manifest, 'utf8')), config);
  });
}

test('refuses modified commands, other installations and unrelated extension IDs before writing', async (t) => {
  const { file, manifest, launcher, config, old } = await fixture(t, false);
  const scripts = launcherScripts(entry.href, file, false);
  const other = new URL('../other/register.ts', entry);
  for (const mismatch of [launcherScripts(other.href, file, false), launcherScripts(entry.href, file + '.json', false)]) {
    await assert.rejects(updateRegistration(manifest, config, mismatch), /different installation/);
  }
  await assert.rejects(updateRegistration(manifest, { ...config, allowed_origins: ['unrelated'] }, scripts));
  assert.equal(await readFile(launcher, 'utf8'), old);
  await writeFile(launcher, old + 'changed');
  await assert.rejects(updateRegistration(manifest, config, scripts), /different installation/);
  assert.equal(await readFile(launcher, 'utf8'), old + 'changed');
  assert.equal(await readFile(manifest, 'utf8'), JSON.stringify(config));
});

test('the exported registration CLI launches the compiled sibling and has no legacy exception', () => {
  const bundle = new URL('register.mjs', entry);
  const scripts = launcherScripts(bundle.href, 'bridge.json', false);
  assert.match(scripts.current, /host\.mjs"/);
  assert.equal(scripts.legacy, undefined);
});
