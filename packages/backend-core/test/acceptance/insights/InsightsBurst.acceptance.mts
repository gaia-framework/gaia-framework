import { up as visits } from '../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261213000500_insight_reviews.js';
import { up as continuity } from '../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261214000300_insight_continuity.js';
import { up as alerts } from '../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261214000400_insight_alerts.js';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import knex from 'knex';
import { InsightWorker } from '../../../src/modules/proactive-intelligence/application/InsightWorker.js';
import type { Sources } from '../../../src/modules/proactive-intelligence/application/Ports.js';
import { defaults, personal } from '../../../src/modules/proactive-intelligence/domain/Insight.js';
import { memoryRules } from '../../../src/modules/proactive-intelligence/domain/MemoryRules.js';
import { KnexInsightRepository } from '../../../src/modules/proactive-intelligence/infrastructure/persistence/KnexInsightRepository.js';
import { up } from '../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261213000100_create_insights.js';
import { up as operations } from '../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261213000300_insight_operations.js';

// Controlled worker test. Measure from a simultaneous wake-up through the SQL
// commit. It excludes host polling latency, remote providers and OS delivery.
const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
const owners = Array.from({ length: 120 }, (_, i) => 'owner-' + i);
const repo = new KnexInsightRepository(db);
const latency: number[] = [];
const sync = repo.sync.bind(repo);
let start: number;
repo.sync = async (...args) => {
  const committed = await sync(...args);
  if (committed && args[2].length === 1) latency.push(performance.now() - start);
  return committed;
};
let unexpected = 0;
const input: Sources = {
  catalog: () => Promise.resolve([]),
  destinations: () => Promise.resolve([personal]),
  valid: () => Promise.resolve(true),
  collect: async (account, scope, now) => {
    await sleep(15);
    return memoryRules(
      [
        {
          id: account.userId,
          observed: now,
          quote: 'I will rehearse the presentation tomorrow.',
          basis: 'saved',
        },
      ],
      scope,
      now,
      'UTC',
    );
  },
  voiceAllowed: () => Promise.resolve(false),
  channels: () => Promise.resolve({ push: false, toast: false }),
  notify: () => {
    unexpected++;
    return Promise.resolve();
  },
  investigate: () => {
    unexpected++;
    return Promise.resolve('');
  },
  rank: () => {
    unexpected++;
    return Promise.resolve([]);
  },
};
try {
  await db.schema.createTable('users', (table) => table.string('id').primary());
  await up(db);
  await operations(db);
  await visits(db);
  await continuity(db);
  await alerts(db);
  const worker = new InsightWorker(repo, input, {
    enabled: true,
    shadow: false,
    actionsEnabled: false,
    model: '',
    dailyModelLimit: 0,
    dailyNotificationLimit: 0,
    reconcileIntervalMs: 60000,
  });
  await db('users').insert(owners.map((id) => ({ id })));
  for (const userId of owners) {
    const owner = await repo.account(userId);
    assert(
      await repo.save(owner, { ...defaults(), revision: 1, enabled: true, sources: ['memory'] }, Date.now()),
    );
  }
  start = performance.now();
  await worker.sweep();
  assert.equal(latency.length, owners.length, 'The first sweep must drain this burst');
  await worker.sweep();
  assert.equal(latency.length, owners.length, 'No second commit expected');
  assert.equal(unexpected, 0);
  for (const id of owners) assert.equal((await repo.items(id, personal)).length, 1);
  latency.sort((a, b) => a - b);
  const p95 = Math.ceil(latency[Math.ceil(owners.length * 0.95) - 1]);
  assert(p95 < 60000);
  console.log(
    'PASS SQLite simultaneous wake-ups',
    owners.length,
    'p95 ms',
    p95,
    'max ms',
    Math.ceil(latency.at(-1)!),
  );
} finally {
  await db.destroy();
}
