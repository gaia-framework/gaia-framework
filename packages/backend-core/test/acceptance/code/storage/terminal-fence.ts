import { hostExecutable } from '@gaia-framework/action-executor-core/checkout';
// Run standalone with the pinned Workspace Executor already available locally.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mock, type Mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Repository } from '../../../../build/src/modules/code/infrastructure/repository/Repository.js';
import { Terminals } from '../../../../build/src/modules/code/infrastructure/repository/Terminal.js';
import { taskFixture } from './task-fixture.ts';

const image =
  'ghcr.io/gaia-framework/gaia-workspace-executor@sha256:caa352f0660c69a9b4e63e58847b32b5bf3b0356c3291c972a5286416f617db4';
const dir = mkdtempSync(join(tmpdir(), 'gaia-terminal-'));
const lifetime = new AbortController();
const terminals = new Terminals(lifetime.signal);

const run = (bin: 'git' | 'docker', ...args: string[]) =>
  execFileSync(hostExecutable(bin, dir), args, {
    cwd: dir,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
  }).trim();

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
  const row = taskFixture(randomUUID(), 'qa');
  row.state = 'review';
  row.version = 1;
  const target = {
    id: row.targetId,
    name: row.repository,
    source,
    branch: row.branch,
    users: [row.owner],
    test: '',
  };
  const repo = new Repository({ directory: dir, image, model: row.model, targets: [target] }, target, row);
  await repo.clone();
  const revision = await repo.tree();
  row.review = { revision, base: revision, diff: '', files: [], checks: [], truncated: false };
  let name: string | undefined;
  const sandbox = repo.sandbox.bind(repo);
  repo.sandbox = (id) => {
    name = id;
    return sandbox(id);
  };
  const request = async (input: Record<string, unknown>) => {
    const snapshot = await terminals.request(row, 'qa', repo, image, input);
    assert.ok('id' in snapshot, 'Expected an active terminal snapshot');
    return snapshot;
  };
  const previousImage = process.env.GAIA_CODE_DEBUG_WEB_IMAGE;
  process.env.GAIA_CODE_DEBUG_WEB_IMAGE = image;
  try {
    // Observe the actual idle timer without sleeping for half an hour. A rejected
    // poll must not keep another client's slot occupied.
    const schedule = globalThis.setTimeout;
    let expire: (() => void) | undefined;
    let refresh: Mock<NodeJS.Timeout['refresh']> | undefined;
    const clock = mock.method(
      globalThis,
      'setTimeout',
      (callback: (...args: unknown[]) => void, duration?: number, ...args: unknown[]) => {
        const timer = schedule(callback, duration, ...args);
        if (duration === 1_800_000) {
          expire = callback;
          refresh = mock.method(timer, 'refresh');
        }
        return timer;
      },
    );
    const first = await request({ op: 'open', version: 1, debugOnly: true }).finally(() =>
      clock.mock.restore(),
    );
    assert.ok(refresh && expire, 'Expected a lease timer');
    const firstRead = { op: 'read', id: first.id };
    const initial = refresh.mock.callCount();
    await request(firstRead);
    assert.equal(refresh.mock.callCount(), initial + 1);
    await assert.rejects(terminals.request(row, 'other', repo, image, firstRead), { status: 409 });
    await assert.rejects(() => request({ ...firstRead, id: randomUUID() }), { status: 409 });
    assert.equal(refresh.mock.callCount(), initial + 1);
    refresh.mock.restore();
    expire();
    await assert.rejects(() => request(firstRead), { status: 409 });
    const preview = await request({ op: 'open', version: 1, debugOnly: true });
    assert.notEqual(preview.id, first.id);
    expire();
    assert.equal((await request({ op: 'read', id: preview.id })).id, preview.id);
    console.log('PASS authorized renewal, idle expiry and stale timer isolation');
    assert.equal(preview.debugOnly, true);
    assert.equal(preview.idleTimeoutSeconds, 1800);
    assert.equal(preview.dap, true);
    assert.equal(name, undefined, 'Opening a preview must not create a shell container');
    assert.equal((await request({ op: 'open', version: 1 })).id, preview.id);
    const read = { op: 'read', id: preview.id };
    await assert.rejects(terminals.request(row, 'other', repo, image, read), { status: 409 });
    for (const op of ['keys', 'resize', 'interrupt', 'line']) {
      await assert.rejects(() => request({ op, id: preview.id, sequence: 0 }), { status: 409 });
    }
    assert.equal((await request(read)).sequence, 0);
    await terminals.disconnect('qa');
    await assert.rejects(() => request(read), { status: 409 });
    await assert.rejects(() => request({ op: 'open', version: 0, debugOnly: true }), { status: 409 });
  } finally {
    if (previousImage === undefined) delete process.env.GAIA_CODE_DEBUG_WEB_IMAGE;
    else process.env.GAIA_CODE_DEBUG_WEB_IMAGE = previousImage;
  }
  const { id } = await request({ op: 'open', version: 1 });
  const reused = await request({ op: 'open', version: 1, debugOnly: true });
  assert.equal(reused.idleTimeoutSeconds, 1800);
  assert.equal(reused.id, id);
  assert.ok(!reused.debugOnly);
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
  await assert.rejects(() => request({ op: 'open', version: 1 }), { name: 'AbortError' });
  await assert.rejects(() => request({ op: 'line', id, sequence: 1, line: 'pwd' }), { name: 'AbortError' });
  for (let n = 0; n < 40 && present(); n++) await delay(150);
  assert.equal(present(), false);
  console.log(
    'PASS interactive shell read its snapshot, rejected reconnect and input on fencing and removed its Docker container',
  );
} finally {
  lifetime.abort();
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
}
