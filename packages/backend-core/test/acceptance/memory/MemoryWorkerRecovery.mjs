// Independent Node processes simulate abrupt loss after claiming durable work. Only a private copy
// of the acceptance fixture is modified. The process has no provider key or authentication secrets.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import knex from 'knex';
import { KnexCognitiveMemoryStore } from '../../../build/src/core/infrastructure/persistence/repositories/memory/KnexCognitiveMemoryStore.js';

const connect = (filename) =>
  knex({ client: 'better-sqlite3', connection: { filename }, useNullAsDefault: true });
if (process.send) {
  const db = connect(process.argv[2]),
    store = new KnexCognitiveMemoryStore(db);
  process.on('message', async ({ op, time, evidence }) => {
    try {
      const result = op === 'lease' ? await store.lease(time) : await store.finish(evidence, [], time);
      process.send({ result });
    } catch (error) {
      process.send({ error: error.name });
    }
  });
}

export async function verifyWorkerRecovery(directory) {
  const path = join(directory, 'recovery.sqlite');
  const main = connect(join(directory, 'test.sqlite'));
  const connection = await main.client.acquireConnection();
  try {
    await connection.backup(path);
  } finally {
    await main.client.releaseConnection(connection);
    await main.destroy();
  }
  const db = connect(path),
    workers = new Set();
  const start = () => {
    const child = fork(new URL(import.meta.url), [path], {
      execArgv: [],
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      windowsHide: true,
    });
    workers.add(child);
    return child;
  };
  async function stop(child) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
    workers.delete(child);
  }
  async function request(child, message) {
    const reply = once(child, 'message', { signal: AbortSignal.timeout(10000) });
    child.send(message);
    const [value] = await reply;
    assert(!value.error, value.error);
    return value.result;
  }
  try {
    // Isolate one genuine, admitted source. Model decisions are irrelevant to lease fencing.
    const source = await db('memory_sources').where({ allowSupport: true }).orderBy('observedAt').first();
    assert(source);
    const time = Date.now();
    await db('memory_sources').update({ availableAt: null, token: null });
    await db('memory_sources')
      .where({ messageId: source.messageId })
      .update({ availableAt: time, attempts: 0 });
    const first = start(),
      second = start();
    const expired = await request(first, { op: 'lease', time });
    assert.equal(expired.messageId, source.messageId);
    assert.equal(await request(second, { op: 'lease', time }), null);
    await stop(first);
    const after = time + 120001;
    const next = await request(second, { op: 'lease', time: after });
    assert.equal(next.messageId, expired.messageId);
    assert.notEqual(next.token, expired.token);
    const restarted = start();
    assert.equal(await request(restarted, { op: 'finish', time: after, evidence: expired }), false);
    assert.equal(await request(second, { op: 'finish', time: after, evidence: next }), true);
    assert.equal(await request(restarted, { op: 'finish', time: after, evidence: next }), false);
    assert.equal(await request(restarted, { op: 'lease', time: after }), null);
    console.info(
      'Separate worker processes recovered the expired lease and rejected stale and duplicate publication.',
    );
  } finally {
    await Promise.all([...workers].map(stop));
    await db.destroy();
  }
}
