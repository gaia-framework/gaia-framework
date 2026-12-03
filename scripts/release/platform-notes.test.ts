import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('stable notes list all public versions for the first release and subsequent updates', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'gaia-platform-notes-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, GITHUB_REPOSITORY: 'example/release-notes' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const notes = (tag: string) => execFileSync(process.execPath, [join(import.meta.dirname, 'platform-notes.ts'), tag, 'HEAD^1'], { cwd, env, encoding: 'utf8' });
  function workspace(name: string, version: string, internal = false) {
    const directory = join(cwd, 'packages', name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: '@gaia-framework/' + name, version, private: internal }));
  }
  function commit(message: string) {
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', message);
  }

  git('init', '-q');
  commit('Before the first release');
  workspace('core-sdk', '2.0.0');
  workspace('cli', '1.1.0');
  workspace('auth-ui', '0.0.1', true);
  writeFileSync(join(cwd, 'packages/core-sdk/CHANGELOG.md'), '# Releases\n');
  commit('First platform version');
  const first = notes('v1.0.0');
  assert.match(first, /^## GAIA Platform v1\.0\.0\r?\n/);
  assert.match(first, /\| — \| 2\.0\.0 \| New \|/);
  assert.match(first, /\| — \| 1\.1\.0 \| New \|/);
  assert.doesNotMatch(first, /auth-ui/);

  workspace('core-sdk', '2.1.0');
  workspace('device-sdk', '1.0.0');
  commit('Second platform version');
  const next = notes('v1.1.0');
  assert.match(next, /^## GAIA Platform v1\.1\.0\r?\n/);
  assert.ok(next.includes('[`@gaia-framework/core-sdk`](https://github.com/example/release-notes/blob/v1.1.0/packages/core-sdk/CHANGELOG.md) | 2.0.0 | 2.1.0 | Updated |'));
  assert.ok(next.includes('| `@gaia-framework/device-sdk` | — | 1.0.0 | New |'));
  assert.ok(next.includes('| `@gaia-framework/cli` | 1.1.0 | 1.1.0 | Unchanged |'));
  assert.equal(next.split('\n').filter(line => line.includes('@gaia-framework/')).length, 3);

  commit('App-only release');
  const appOnly = notes('v1.1.1');
  assert.equal(appOnly.split('\n').filter(line => line.endsWith('| Unchanged |')).length, 3);
  assert.doesNotMatch(appOnly, /\| (Updated|New) \|/);
});
