import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { hostExecutable } from './HostExecutable.js';

test('host tools support custom install directories and skip PATH entries under the checkout', (t) => {
  const original = process.env.PATH;
  const root = mkdtempSync(join(tmpdir(), 'gaia-tool-'));
  const workspace = join(root, 'checkout');
  const custom = join(root, 'custom install');
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  t.after(() => {
    if (original === undefined) delete process.env.PATH;
    else process.env.PATH = original;
    for (const directory of [workspace, custom]) {
      unlinkSync(join(directory, name));
      rmdirSync(directory);
    }
    rmdirSync(root);
  });

  for (const directory of [workspace, custom]) {
    mkdirSync(directory);
    writeFileSync(join(directory, name), '', { mode: 0o700 });
  }
  const install = process.platform === 'win32' ? '"' + custom + '"' : custom;
  process.env.PATH = ['', '.', 'bin', workspace, install].join(delimiter);
  assert.equal(hostExecutable('git', workspace), realpathSync.native(join(custom, name)));
});
