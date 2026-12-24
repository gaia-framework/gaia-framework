// Run standalone with the pinned Workspace Executor already available locally.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { Repository } from '../../../build/src/modules/code/infrastructure/Repository.js';
import { Terminals } from '../../../build/src/modules/code/infrastructure/Terminal.js';

const image =
  'ghcr.io/gaia-framework/gaia-workspace-executor@sha256:caa352f0660c69a9b4e63e58847b32b5bf3b0356c3291c972a5286416f617db4';
const dir = mkdtempSync(join(tmpdir(), 'gaia-terminal-'));
const lifetime = new AbortController();
const terminals = new Terminals(lifetime.signal);
const run = (bin, ...args) =>
  execFileSync(bin, args, { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 10000 }).trim();
try {
  const source = join(dir, 'source');
  run('git', 'init', '--quiet', '--initial-branch=develop', 'source');
  writeFileSync(join(source, 'README.md'), 'review-marker\n');
  run('git', '-C', source, 'add', 'README.md');
  run(
    'git',
    '-C',
    source,
    '-c',
    'user.name=QA',
    '-c',
    'user.email=qa@example.test',
    '-c',
    'core.hooksPath=' + join(dir, 'no-hooks'),
    'commit',
    '--quiet',
    '--no-gpg-sign',
    '-m',
    'QA',
  );
  const row = { id: randomUUID(), version: 1, state: 'review' };
  const repo = new Repository({ directory: dir }, { source, branch: 'develop' }, row);
  await repo.clone();
  row.review = { revision: await repo.tree() };
  let name;
  const sandbox = repo.sandbox.bind(repo);
  repo.sandbox = (id) => {
    name = id;
    return sandbox(id);
  };
  const request = (input) => terminals.request(row, 'qa', repo, image, input);
  const { id } = await request({ op: 'open', version: 1 });
  await request({ op: 'line', line: 'cat README.md', sequence: 0, id });
  for (let n = 0; n < 40; n++) {
    if ((await request({ op: 'read', id })).output.includes('review-marker')) break;
    await delay(100);
  }
  assert.match((await request({ op: 'read', id })).output, /review-marker/);
  const present = () =>
    run('docker', 'ps', '-a', '--filter', 'name=^/' + name + '$', '--format', '{{.Names}}') === name;
  assert.ok(present());
  lifetime.abort();
  await assert.rejects(request({ op: 'open', version: 1 }), { name: 'AbortError' });
  await assert.rejects(request({ op: 'line', id, sequence: 1, line: 'pwd' }), { name: 'AbortError' });
  for (let n = 0; n < 40 && present(); n++) await delay(150);
  assert.equal(present(), false);
  console.log(
    'PASS interactive shell read its snapshot, rejected reconnect and input on fencing and removed its Docker container',
  );
} finally {
  lifetime.abort();
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
}
