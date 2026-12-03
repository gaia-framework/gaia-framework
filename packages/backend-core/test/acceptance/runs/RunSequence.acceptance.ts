import 'reflect-metadata';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import createKnex, { type Knex } from 'knex';
import { KnexRunEventSequenceGenerator } from '../../../src/core/infrastructure/events/run-events/KnexRunEventSequenceGenerator.js';
import { up as createEvents } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20260322164906_create_run_events_table.js';
import { up as uniqueSequences } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20260323103100_add_run_event_sequence_unique_index.js';
import { up as createSequences } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20261020000200_create_run_event_sequences_table.js';

assert.equal(process.env.GAIA_RUN_SEQUENCE_ACCEPTANCE, '1', 'Explicit disposable PostgreSQL opt-in required');

const docker = promisify(execFile);
const nonce = randomBytes(8).toString('hex');
const container = `gaia-sequence-${nonce}`;
const database = `gaia_sequence_${nonce}`;
const password = randomBytes(32).toString('hex');
const image = 'postgres:18.6-bookworm';
const clients: Knex[] = [];
const output = new URL('../../../../../artifacts/run-sequence/', import.meta.url);
const results: unknown[] = [];
let outcome = 'failed';

try {
  await docker('docker', ['run', '-d', '--name', container, '-p', '127.0.0.1::5432',
    '-e', 'POSTGRES_DB', '-e', 'POSTGRES_USER', '-e', 'POSTGRES_PASSWORD', image], {
    windowsHide: true,
    env: { ...process.env, POSTGRES_DB: database, POSTGRES_USER: 'gaia_sequence', POSTGRES_PASSWORD: password },
  });
  const { stdout } = await docker('docker', ['port', container, '5432/tcp'], { windowsHide: true });
  const port = Number(stdout.trim().split(':').at(-1));

  assert(Number.isInteger(port) && port > 0);

  for (let attempt = 0; ; attempt += 1) {
    const ready = await docker('docker', ['exec', container, 'pg_isready', '-U', 'gaia_sequence', '-d', database],
      { windowsHide: true }).then(() => true, () => false);

    if (ready) break;

    assert(attempt < 60, 'Owned PostgreSQL did not become ready');
    await delay(250);
  }

  const connection = { host: '127.0.0.1', port, user: 'gaia_sequence', password, database };

  for (let index = 0; index < 4; index += 1) clients.push(createKnex({ client: 'pg', connection, pool: { min: 0, max: 10 } }));

  for (let attempt = 0; ; attempt += 1) {
    const ready = await clients[0].raw('SELECT 1').then(() => true, () => false);

    if (ready) break;

    assert(attempt < 20, 'Owned authenticated PostgreSQL endpoint did not become ready');
    await delay(250);
  }

  await prepare(clients[0]);
  await verifyMigrationAndConcurrency();

  // Includes event persistence, but excludes provider, Redis, projection and SSE work.
  // Rates are explicit synthetic workload profiles, not production capacity promises.
  for (const runCount of [1, 10, 50]) results.push(await measure(runCount, 50, 150));

  outcome = 'passed';
} finally {
  try {
    await mkdir(output, { recursive: true });
    await writeFile(new URL(`${Date.now()}-${outcome}.json`, output), JSON.stringify({
      outcome, at: new Date().toISOString(), node: process.version, image, paidRequests: 0,
      allocatorSha256: createHash('sha256').update(await readFile(new URL(
        '../../../src/core/infrastructure/events/run-events/KnexRunEventSequenceGenerator.ts', import.meta.url))).digest('hex'),
      boundary: 'Loopback PostgreSQL: actual allocator and migrations plus individual event inserts; not full Run throughput',
      checks: results,
    }, null, 2));
  } finally {
    const closed = await Promise.allSettled(clients.map(client => client.destroy()));

    assert(/^gaia-sequence-[a-f0-9]{16}$/.test(container));
    await docker('docker', ['rm', '-f', '-v', container], { windowsHide: true });

    assert(closed.every(result => result.status === 'fulfilled'), 'An owned PostgreSQL pool failed to close');
  }
}

async function prepare(db: Knex): Promise<void> {
  await db.raw('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
  await db.schema.createTable('runs', table => table.uuid('id').primary());
  await createEvents(db);
  await uniqueSequences(db);
  await db.schema.createTable('run_recovery_projections', table => {
    table.uuid('runId').primary();
    table.integer('latestSequence').notNullable();
  });
}

async function verifyMigrationAndConcurrency(): Promise<void> {
  const db = clients[0];
  const [active, pruned] = [randomUUID(), randomUUID()];

  await db('runs').insert([{ id: active }, { id: pruned }]);
  await append(db, active, 7);
  await db('run_recovery_projections').insert([{ runId: active, latestSequence: 5 }, { runId: pruned, latestSequence: 100 }]);
  await createSequences(db);

  const allocators = clients.map(client => new KnexRunEventSequenceGenerator(client));

  assert.equal(await allocators[0].next(pruned), 101);

  const outstanding = await allocators[0].next(active);

  assert.equal(outstanding, 8);
  await allocators[1].initialize(active, 7);

  const allocated = await Promise.all(Array.from({ length: 400 }, (_, index) => allocators[index % 4].next(active)));
  const orderedAllocations = [...allocated];

  orderedAllocations.sort((a, b) => a - b);

  assert.deepEqual(orderedAllocations, Array.from({ length: 400 }, (_, index) => index + 9));

  const lastAllocated = orderedAllocations.at(-1)!;

  await append(db, active, lastAllocated);

  await assert.rejects(append(clients[1], active, lastAllocated), { code: '23505' });

  // Event commit order need not match allocation order; the repository cursor is ordered.
  const lower = await allocators[0].next(active);
  const higher = await allocators[1].next(active);

  await append(db, active, higher);
  await append(db, active, lower);

  const persisted = await db('run_events').where({ runId: active }).andWhere('sequence', '>', lastAllocated).orderBy('sequence');

  assert.deepEqual(persisted.map(row => row.sequence), [lower, higher]);
  await allocators[0].initialize(active, higher);

  assert.equal(await allocators[1].next(active), higher + 1);
  await allocators[0].clear(active);

  assert.equal(await allocators[2].next(active), higher + 2);
  results.push({ atomicConcurrentAllocations: 400, connections: 4, uniqueConstraint: '23505',
    seededFromEventsAndPrunedProjection: true, outstandingAllocationNotReused: true, orderedSqlReadWithGap: true });
}

async function append(db: Knex, runId: string, sequence: number): Promise<void> {
  await db('run_events').insert({ id: randomUUID(), runId, sequence,
    type: 'message.delta', payload: { event: 'message.delta', contentItemId: 'text', delta: 'sample text ' }, createdAt: new Date() });
}

async function measure(runCount: number, eventsPerSecond: number, eventsPerRun: number) {
  const runs = Array.from({ length: runCount }, () => randomUUID());

  await clients[0]('runs').insert(runs.map(id => ({ id })));

  const allocators = clients.map(client => new KnexRunEventSequenceGenerator(client));
  const allocationMs: number[] = [];
  const persistedMs: number[] = [];
  const scheduleLagMs: number[] = [];
  const startedAt = performance.now();

  await Promise.all(runs.map(async (runId, runIndex) => {
    const client = clients[runIndex % clients.length];
    const allocator = allocators[runIndex % allocators.length];

    for (let index = 0; index < eventsPerRun; index += 1) {
      const due = startedAt + index * 1000 / eventsPerSecond;
      const remaining = due - performance.now();

      if (remaining > 0) await delay(remaining);

      const began = performance.now();

      scheduleLagMs.push(Math.max(0, began - due));

      const sequence = await allocator.next(runId);

      allocationMs.push(performance.now() - began);

      assert.equal(sequence, index + 1);
      await append(client, runId, sequence);
      persistedMs.push(performance.now() - began);
    }
  }));

  const elapsedMs = performance.now() - startedAt;
  const stored = await clients[0]('run_events').whereIn('runId', runs).count({ total: '*' }).first();

  assert.equal(Number(stored?.total), runCount * eventsPerRun);

  const result = { runCount, eventsPerSecondPerRun: eventsPerSecond, events: runCount * eventsPerRun,
    elapsedMs: Math.round(elapsedMs), achievedEventsPerSecond: Math.round(runCount * eventsPerRun * 1000 / elapsedMs),
    allocationMs: distribution(allocationMs), allocationAndInsertMs: distribution(persistedMs), scheduleLagMs: distribution(scheduleLagMs) };

  console.log(JSON.stringify(result));

  return result;
}

function distribution(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (fraction: number) => Math.round(sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] * 100) / 100;

  return { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), max: percentile(1) };
}
