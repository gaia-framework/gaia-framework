import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveCliDirectory } from '../src/config/cliDirectory.js';

test('a legacy CLI namespace moves together without disturbing admin or device state', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gaia-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const legacy = join(home, '.gaiaframework', 'cli');
  await mkdir(legacy, { recursive: true });
  await writeFile(join(legacy, 'oauth-sessions.json'), 'fixture');
  const runtime = join(home, '.gaia', 'device-runtimes');
  await mkdir(runtime, { recursive: true });

  const directory = resolveCliDirectory('cli', home);
  assert.equal(directory, join(home, '.gaia', 'cli'));
  assert.equal(await readFile(join(directory, 'oauth-sessions.json'), 'utf8'), 'fixture');
  assert.equal(existsSync(legacy), false);
  assert.equal(resolveCliDirectory('cli', home), directory);
  assert.equal(existsSync(runtime), true);
  assert.equal(resolveCliDirectory('admin-cli', home), join(home, '.gaia', 'admin-cli'));
});

test('conflicting CLI directories are preserved for reconciliation', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gaia-conflict-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  for (const root of ['.gaia', '.gaiaframework']) {
    await mkdir(join(home, root, 'admin-cli'), { recursive: true });
    await writeFile(join(home, root, 'admin-cli', 'profiles.json'), root);
  }
  assert.throws(() => resolveCliDirectory('admin-cli', home), /Both .* exist/);
  for (const root of ['.gaia', '.gaiaframework']) {
    assert.equal(await readFile(join(home, root, 'admin-cli', 'profiles.json'), 'utf8'), root);
  }
});
