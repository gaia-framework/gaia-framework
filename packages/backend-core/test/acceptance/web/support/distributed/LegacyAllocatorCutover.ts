import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import createKnex, { type Knex } from 'knex';
import { createClient } from 'redis';

export interface LegacyProducerState {
  admissionClosed: boolean;
  pendingAppends: number;
  exited: boolean;
  exitCode: number | null;
}

interface Producer extends LegacyProducerState {
  child: ChildProcess;
  messages: Record<string, unknown>[];
  diagnostic: string;
}

export function assertLegacyFleetDrained(states: readonly LegacyProducerState[]): void {
  assert(states.length >= 2, 'Every old producer must be inventoried');
  assert(states.every(state => state.admissionClosed), 'Old producer admission is still open');
  assert(states.every(state => state.pendingAppends === 0), 'Old event publication/append is pending');
  assert(states.every(state => state.exited && state.exitCode === 0), 'Every old producer must exit cleanly before migration');
}

export async function rehearseLegacyAllocatorCutover(database: Knex, redisUrl: string, nonce: string) {
  assert(/^[a-f0-9]{16}$/.test(nonce));

  const connection = database.client.config.connection;

  assert(connection && typeof connection === 'object' && 'database' in connection
    && connection.database === `gaia_web_${nonce}` && 'host' in connection && connection.host === '127.0.0.1');

  const schema = `allocator_cutover_${nonce}`;

  await database.schema.createSchema(schema);

  const db = createKnex({ client: 'pg', connection, searchPath: [schema] });
  const second = createKnex({ client: 'pg', connection, searchPath: [schema] });
  const redis = createClient({ url: redisUrl });

  redis.on('error', () => undefined);

  const producers: Producer[] = [];

  try {
    await redis.connect();

    const [active, pruned, empty] = [randomUUID(), randomUUID(), randomUUID()];

    await prepareHistory(db, active, pruned, empty);

    for (let index = 0; index < 2; index += 1) producers.push(await startProducer(connection, schema, redisUrl));

    assert.equal((await command(producers[1], { type: 'allocate', runId: active })).sequence, 8);
    assert.equal((await command(producers[0], { type: 'allocate', runId: active, hold: true })).sequence, 9);
    await closeAdmission(producers);

    assert.equal((await command(producers[0], { type: 'allocate', runId: active })).type, 'rejected');
    assert.equal(Number(await redis.get(`gaia:runs:sequence:${active}`)), 9);
    assert.equal(await highestPersistedSequence(db, active), 8);
    await assert.rejects(migrateDrainedFleet(db, producers), /publication\/append is pending/);
    assert.equal(await db.schema.hasTable('run_event_sequences'), false, 'Incomplete drain cannot apply migration');

    await command(producers[0], { type: 'release' });
    await waitUntil(() => producers.every(producer => producer.exited), 'Old producer clean exit');

    for (const producer of producers) {
      assert.equal(producer.exitCode, 0);
      assert.equal(producer.pendingAppends, 0, 'Old producer acknowledged committed append drain before exit');
    }

    assert.equal(await highestPersistedSequence(db, active), 9);
    await migrateDrainedFleet(db, producers);

    const { KnexRunEventSequenceGenerator } = await import('../../../../../build/src/core/infrastructure/events/run-events/KnexRunEventSequenceGenerator.js');
    const allocators = [new KnexRunEventSequenceGenerator(db), new KnexRunEventSequenceGenerator(second)];
    const allocated = await Promise.all(Array.from({ length: 100 }, (_, index) => allocators[index % 2].next(active)));

    allocated.sort((left, right) => left - right);

    assert.deepEqual(allocated, Array.from({ length: 100 }, (_, index) => index + 10));
    assert.equal(await allocators[0].next(pruned), 101);
    assert.equal(await allocators[1].next(empty), 1);

    return {
      boundary: 'Two legacy Redis counter protocol processes and minimal owned history schema; not a previous-release binary or production rollout',
      protocolReference: '73c14ff3f^:packages/backend-core/src/core/infrastructure/events/run-events/RedisRunEventSequenceGenerator.ts',
      legacyProducerSha256: createHash('sha256').update(await readFile(new URL('./LegacyAllocatorProducer.ts', import.meta.url))).digest('hex'),
      schema, producerPids: producers.map(producer => producer.child.pid),
      oldAdmissionRejected: true, pendingAppendBlockedMigration: true,
      oldPersistedHighWaterBeforeDrain: 8, oldAllocatedHighWater: 9, oldPersistedHighWaterAfterDrain: 9,
      allOldProcessesExitedBeforeMigration: true,
      migratedActiveHighWater: 9, migratedPrunedProjectionHighWater: 100,
      newConcurrentAllocations: 100, firstNewSequence: allocated[0], lastNewSequence: allocated.at(-1),
      prunedNextSequence: 101, emptyNextSequence: 1,
    };
  } finally {
    await Promise.all(producers.map(stopProducer));

    if (redis.isOpen) await redis.quit();

    await Promise.all([db.destroy(), second.destroy()]);
  }
}

async function prepareHistory(db: Knex, active: string, pruned: string, empty: string): Promise<void> {
  await db.schema.createTable('runs', table => table.uuid('id').primary());
  await db.schema.createTable('run_events', table => {
    table.uuid('runId').notNullable();
    table.integer('sequence').notNullable();
    table.unique(['runId', 'sequence']);
  });
  await db.schema.createTable('run_recovery_projections', table => {
    table.uuid('runId').primary();
    table.integer('latestSequence');
  });
  await db('runs').insert([active, pruned, empty].map(id => ({ id })));
  await db('run_events').insert(Array.from({ length: 7 }, (_, index) => ({ runId: active, sequence: index + 1 })));
  await db('run_recovery_projections').insert([{ runId: active, latestSequence: 3 }, { runId: pruned, latestSequence: 100 }]);
}

async function highestPersistedSequence(db: Knex, runId: string): Promise<number> {
  const row = await db('run_events').where({ runId }).max('sequence as value').first();

  assert(row);

  return Number(row.value);
}

async function migrateDrainedFleet(db: Knex, producers: readonly LegacyProducerState[]): Promise<void> {
  assertLegacyFleetDrained(producers);

  const { up } = await import('../../../../../build/src/core/infrastructure/persistence/db/knex/migrations/runs/20261020000200_create_run_event_sequences_table.js');

  await db.transaction(transaction => up(transaction));
}

async function startProducer(connection: object, schema: string, redisUrl: string): Promise<Producer> {
  // Knex intentionally makes password non-enumerable; carry it only in this
  // owned child environment, never command arguments, diagnostics or receipts.
  const childConnection = { ...connection, password: Reflect.get(connection, 'password') };
  const child = spawn(process.execPath, [fileURLToPath(new URL('./LegacyAllocatorProducer.ts', import.meta.url))], {
    env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, GAIA_WEB_DISTRIBUTED_ACCEPTANCE: '1',
      GAIA_CUTOVER_CONNECTION: JSON.stringify(childConnection), GAIA_CUTOVER_SCHEMA: schema, REDIS_URL: redisUrl },
    windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  const producer: Producer = { child, admissionClosed: false, pendingAppends: 0, exited: false, exitCode: null, messages: [], diagnostic: '' };

  child.stderr?.on('data', chunk => {
    const secret = 'password' in connection ? String(connection.password) : '';
    const text = String(chunk);

    producer.diagnostic = (producer.diagnostic + (secret ? text.replaceAll(secret, '[redacted]') : text)).slice(-2000);
  });
  child.on('message', value => {
    if (!value || typeof value !== 'object') return;

    const message = value as Record<string, unknown>;

    producer.messages.push(message);

    if (message.type === 'drained') producer.pendingAppends = Number(message.pending);
  });
  child.on('exit', code => {
    producer.exited = true;
    producer.exitCode = code;
  });
  child.on('error', () => { producer.exited = true; });

  try {
    await waitUntil(() => producer.messages.some(message => message.type === 'ready'), 'Old producer ready', producer);

    return producer;
  } catch (error) {
    await stopProducer(producer);

    throw error;
  }
}

async function command(producer: Producer, body: object): Promise<Record<string, unknown>> {
  const requestId = randomUUID();

  producer.child.send({ ...body, requestId });
  await waitUntil(() => producer.messages.some(message => message.requestId === requestId), 'Old producer command acknowledgement', producer);

  return producer.messages.find(message => message.requestId === requestId)!;
}

async function closeAdmission(producers: Producer[]): Promise<void> {
  for (const producer of producers) {
    const reply = await command(producer, { type: 'drain' });

    assert.equal(reply.type, 'closed');
    producer.admissionClosed = true;
    producer.pendingAppends = Number(reply.pending);
  }
}

async function waitUntil(condition: () => boolean, label: string, producer?: Producer): Promise<void> {
  const deadline = Date.now() + 15_000;

  while (!condition()) {
    assert(!producer?.exited, `${label}: producer exited before acknowledgement: ${producer?.diagnostic ?? ''}`);
    assert(Date.now() < deadline, `${label} deadline`);
    await delay(10);
  }
}

async function stopProducer(producer: Producer): Promise<void> {
  if (producer.exited) return;

  const stopped = new Promise<void>(done => producer.child.once('exit', () => done()));

  producer.child.kill('SIGKILL');
  await stopped;
}
