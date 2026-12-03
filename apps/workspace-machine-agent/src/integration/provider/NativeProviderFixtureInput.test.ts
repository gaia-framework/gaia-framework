import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { nativeProviderFixtureInput } from './NativeProviderFixtureInput.js';

test('qualification CLI accepts one UUID and confines its canonical input directory', () => {
  const attempt = randomUUID();
  assert.deepEqual(nativeProviderFixtureInput([attempt]), { attempt, directory: `/var/lib/gaia-machine-provider-qualification/${attempt}/input` });
  for (const args of [[], [attempt, 'extra'], ['../config'], ['/etc'], ['C:\\private'], [`${attempt}/../input`],
    [`${attempt}\n`], ['AAAAAAAA-AAAA-4AAA-AAAA-AAAAAAAAAAAA'], ['%2e%2e%2f'], [`${attempt}\0`]]) {
    assert.throws(() => nativeProviderFixtureInput(args), /qualification UUID/);
  }
});

test('native launcher refuses a configuration symlink before reading its target or taking the agent lock', {
  skip: process.platform !== 'linux' || process.getuid?.() !== 0 ? 'Requires the root-owned Linux fixture input boundary' : false,
}, async () => {
  const attempt = randomUUID(), { directory } = nativeProviderFixtureInput([attempt]);
  const root = `/var/lib/gaia-machine-provider-qualification/${attempt}`;
  const target = join(root, 'private-target.json');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(target, 'PRIVATE_FIXTURE_TARGET_MUST_NOT_BE_READ', { mode: 0o600, flag: 'wx' });
  await symlink(target, join(directory, 'config.json'));
  let passed = false;
  try {
    const child = spawnSync(process.execPath, [fileURLToPath(new URL('./nativeAgentFixture.acceptance.js', import.meta.url)), attempt], {
      env: { ...process.env, GAIA_MACHINE_PROVIDER_FIXTURE: 'true' }, encoding: 'utf8', timeout: 10_000,
    });
    assert.equal(child.error, undefined); assert.equal(child.status, 1);
    assert.match(child.stderr, /Machine operator input is unavailable/);
    assert(!child.stderr.includes('PRIVATE_FIXTURE_TARGET_MUST_NOT_BE_READ'));
    passed = true;
  } finally {
    // Keep failed fixture evidence; remove only the newly created, exact UUID directory on success.
    if (passed) { assert.equal(directory, `${root}/input`); await rm(root, { recursive: true }); }
  }
});
