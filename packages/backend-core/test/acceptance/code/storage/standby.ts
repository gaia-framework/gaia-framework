import { hostExecutable } from '@gaia-framework/action-executor-core/checkout';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { Coordinator } from '../../../../build/src/modules/code/infrastructure/replication/Coordinator.js';
import { Journal } from '../../../../build/src/modules/code/infrastructure/persistence/Journal.js';
import { taskFixture } from './task-fixture.ts';

const acquire = (dir: string, lost: () => void = () => {}) => Coordinator.acquire('pilot', dir, lost);

if (process.argv[2] && process.send) {
  await acquire(process.argv[2]);
  const j = new Journal(process.argv[2]);
  j.save({
    ...taskFixture('test', 'alice'),
    base: 'base',
    queuedPrompt: 'do not replay',
  });
  j.reserve('alice', 'push', 'approved', 'test');
  process.send('active');
  await wait(30000);
  process.exit(3);
}

if (process.argv.length > 2) throw new Error('Run the disposable standalone proof without arguments');
const dir = mkdtempSync(join(tmpdir(), 'gaia-recovery-'));
const pw = randomUUID();
const docker = (...args: string[]) =>
  execFileSync(hostExecutable('docker', dir), args, {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
process.env.POSTGRES_PASSWORD = pw;
const id = docker(
  'run',
  '--rm',
  '-d',
  '--memory',
  '200m',
  '-e',
  'POSTGRES_PASSWORD',
  '-p',
  '127.0.0.1::5432',
  'postgres:17-alpine',
);
let child;
try {
  const port = docker('port', id, '5432/tcp').split(':').at(-1);
  process.env.GAIA_CODE_COORDINATOR_URL = 'postgresql://postgres:' + pw + '@127.0.0.1:' + port + '/postgres';
  for (let n = 0; n < 60; n++) {
    try {
      docker('exec', id, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres');
      break;
    } catch {
      await wait(500);
    }
  }
  child = fork(fileURLToPath(import.meta.url), [dir], { windowsHide: true });
  await Promise.race([
    once(child, 'message'),
    once(child, 'exit').then(() => {
      throw new Error('primary failed');
    }),
  ]);
  await assert.rejects(acquire(dir), /Another Code coordinator/);
  assert.throws(() => new Journal(dir), /exclusive Code coordinator/);
  const done = once(child, 'exit');
  child.kill();
  await done;
  console.log('Concurrent admission refused, owner terminated');
  await assert.rejects(acquire(dir + '-wrong'), /volume is missing/);
  const fenced = Promise.withResolvers<boolean>();
  const c = await acquire(dir, () => fenced.resolve(true));
  const j = new Journal(dir);
  const task = j.get('alice', 'test');
  assert.equal(task.state, 'blocked');
  assert.equal(task.interruptedBase, 'base');
  assert.equal(task.queuedPrompt, undefined);
  const prior = j.prior('alice', 'push', 'approved');
  assert.ok(prior);
  assert.equal(prior.result, undefined);
  console.log('Wrong volume refused, takeover retained review base and pending receipt without replay');
  await wait(3600);
  c.assertActive();
  docker('stop', '-t', '1', id);
  assert.equal(
    await Promise.race([fenced.promise, wait(4000, false, { ref: false })]),
    true,
    'Coordinator did not fence the writer within four seconds',
  );
  assert.throws(() => c.assertActive());
  j.close();
  console.log('Coordinator loss fenced active owner');
} finally {
  if (child?.exitCode === null && !child.killed) child.kill();
  try {
    docker('stop', '-t', '1', id);
  } catch {
    // The test may already have stopped the container.
  }
  if (dir.startsWith(join(tmpdir(), 'gaia-recovery-'))) rmSync(dir, { recursive: true, force: true });
}
