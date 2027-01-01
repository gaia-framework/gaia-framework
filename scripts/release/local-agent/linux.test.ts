import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('Linux package export rejects invalid release versions and preserves existing files', t => {
  const dir = mkdtempSync(join(tmpdir(), 'gaia-linux-output-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
  const run = (args: string[], status: number) => {
    const result = spawnSync(bash, ['linux.sh', ...args], { cwd: import.meta.dirname, encoding: 'utf8' });
    assert.equal(result.status, status, result.stderr);
  };
  for (const version of ['1.2.3-beta.1', 'v1.2.3', '01.2.3', '1.2.3\n4.5.6', '../1.2.3']) {
    run([version, dir], 64);
  }
  assert.deepEqual(readdirSync(dir), []);
  writeFileSync(join(dir, '.keep'), 'previous');
  run(['1.2.3', dir], 65);
  assert.equal(readFileSync(join(dir, '.keep'), 'utf8'), 'previous');
  assert.deepEqual(readdirSync(dir), ['.keep']);
});
