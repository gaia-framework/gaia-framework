import { hostExecutable } from '@gaia-framework/action-executor-core/checkout';
// Run once per step with an isolated PostgreSQL database and a fresh temporary working
// directory on each computer. See README. No account credentials or repository data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Coordinator } from '../../../../build/src/modules/code/infrastructure/replication/Coordinator.js';
import { Journal } from '../../../../build/src/modules/code/infrastructure/persistence/Journal.js';

import { WorkflowStore } from '../../../../build/src/modules/code/infrastructure/persistence/WorkflowStore.js';

const step = process.argv[2];
assert.ok(['seed', 'blocked', 'resume', 'stale', 'verify', 'degraded'].includes(step));
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const { url, key, cluster, synchronous = false } = JSON.parse((await lines.next()).value);
assert.equal(new URL(url).hostname, '127.0.0.1');
assert.match(cluster, /^qa_[0-9a-f]{16}$/);

// Only interrupt the test process's own PostgreSQL socket, even on a shared development host.
async function interruptibleConnection(endpoint) {
  const route = new URL(endpoint);
  const sockets = new Set();
  const proxy = createServer((local) => {
    const upstream = connect(Number(route.port || 5432), '127.0.0.1');
    for (const [source, target] of [
      [local, upstream],
      [upstream, local],
    ]) {
      sockets.add(source);
      source.once('error', () => source.destroy());
      source.once('close', () => {
        sockets.delete(source);
        target.destroy();
      });
      source.pipe(target);
    }
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  proxy.unref();
  const forwarded = new URL(endpoint);
  forwarded.port = String(proxy.address().port);
  return {
    url: forwarded.href,
    disconnect() {
      proxy.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}

const link = step === 'seed' ? await interruptibleConnection(url) : null;
const fenced = Promise.withResolvers();
process.env.GAIA_CODE_COORDINATOR_URL = link?.url ?? url;
process.env.GAIA_CODE_REPLICA_KEY = key;
const dir = resolve(cluster + (step === 'verify' ? '-' + randomUUID() : ''));
if (step === 'verify' || step === 'resume' || step === 'degraded') assert.equal(existsSync(dir), false);
if (step === 'stale') assert.equal(existsSync(dir), true);
let expectFence = false;
const mount = () =>
  Coordinator.acquire(
    cluster,
    dir,
    () => {
      fenced.resolve();
      if (!expectFence) process.exitCode = 1;
    },
    true,
    synchronous === true,
  );
if (step === 'degraded') {
  assert.equal(synchronous, true);
  await assert.rejects(mount(), /synchronous physical standby/);
  assert.equal(existsSync(dir), false);
} else if (step === 'blocked' || step === 'stale') {
  await assert.rejects(
    mount(),
    step === 'blocked' ? /Another Code coordinator is active/ : /volume|replica/i,
  );
} else {
  const lease = await mount();
  try {
    const journal = new Journal(dir);
    try {
      const repo = resolve(dir, 'fixture.git');
      const git = (args, input) =>
        execFileSync(hostExecutable('git', dir), ['--git-dir=' + repo, ...args], {
          encoding: 'utf8',
          input,
          windowsHide: true,
        }).trim();
      const workflows = new WorkflowStore(journal.db);
      await lease.replica.attach(journal.db);
      if (step === 'seed') {
        await lease.replica.write(async () => {
          git(['init', '--quiet', '--bare']);
          const oid = git(['hash-object', '-w', '--stdin'], 'retained edit\n');
          git(['update-ref', 'refs/qa/review', oid]);
          journal.reserve('owner', 'draft', cluster, 'session');
          journal.finish('owner', 'draft', { revision: oid });
          workflows.create(
            {
              owner: 'owner',
              id: cluster,
              state: 'running',
              expires: Date.now() + 3600000,
              grant: 'fixture',
              steps: [
                { id: 'build', revision: 'v1', after: [], operation: 'draft', state: 'running' },
                { id: 'review', revision: 'v1', after: ['build'], operation: 'resumed', state: 'waiting' },
              ],
            },
            'workflow-request',
            cluster,
          );
        });
        console.log('READY');
        // Keep the live lease until the independent host probes it.
        const action = (await lines.next()).value;
        if (action === 'disconnect' || action === 'primary-loss') {
          expectFence = true;
          if (action === 'disconnect') link.disconnect();
          else console.log('ARMED');
          const timer = setTimeout(() => fenced.reject(new Error('Coordinator did not fence')), 15000);
          try {
            await fenced.promise;
          } finally {
            clearTimeout(timer);
          }
          assert.throws(() => lease.assertActive(), /coordinator unavailable/i);
          let wrote = false;
          await assert.rejects(
            lease.replica.write(async () => {
              wrote = true;
            }),
            /coordinator unavailable/i,
          );
          assert.equal(wrote, false);
          if (action === 'primary-loss') link.disconnect();
          console.log('FENCED');
          assert.equal((await lines.next()).value, 'release');
          assert.throws(() => lease.assertActive(), /coordinator unavailable/i);
        } else {
          assert.equal(action, 'release');
        }
      } else {
        const oid = git(['rev-parse', 'refs/qa/review']);
        assert.equal(git(['cat-file', 'blob', oid]), 'retained edit');
        assert.deepEqual(journal.prior('owner', 'draft', cluster), {
          id: 'session',
          result: { revision: oid },
        });
        const plan = workflows.prior('owner', 'workflow-request', cluster);
        assert.equal(plan.id, cluster);
        assert.equal(workflows.receipt('owner', plan.steps[0].operation), 'session');
        if (step === 'resume')
          await lease.replica.write(async () => {
            assert.equal(plan.steps[1].state, 'waiting');
            plan.steps[0].state = 'passed';
            plan.steps[1].state = 'running';
            workflows.save(plan);
            const updated = git(['hash-object', '-w', '--stdin'], 'resumed edit\n');
            git(['update-ref', 'refs/qa/resumed', updated]);
            journal.reserve('owner', 'resumed', cluster, 'session');
            journal.finish('owner', 'resumed', { revision: updated });
          });
        if (step === 'verify') {
          assert.equal(plan.steps[1].state, 'running');
          assert.equal(workflows.receipt('owner', plan.steps[1].operation), 'session');
          const resumed = git(['rev-parse', 'refs/qa/resumed']);
          assert.equal(git(['cat-file', 'blob', resumed]), 'resumed edit');
          assert.equal(journal.prior('owner', 'resumed', cluster).result.revision, resumed);
        }
      }
    } finally {
      journal.close();
    }
  } finally {
    await lease.close();
  }
}
console.log('PASS', process.platform, step);
