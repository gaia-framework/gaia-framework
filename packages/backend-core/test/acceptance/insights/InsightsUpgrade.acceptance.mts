// Run from the repository root with Docker available:
// node --import tsx packages/backend-core/test/acceptance/insights/InsightsUpgrade.acceptance.mts
// Only creates its own databases. Never reads a configured URL or uses a real notification provider.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fg from 'fast-glob';
import knex, { type Knex } from 'knex';
import { savedPledgePredicate } from '../../../src/core/infrastructure/persistence/dao/knex/CommitmentIndex.js';
import { InsightWorker } from '../../../src/modules/proactive-intelligence/application/InsightWorker.js';
import type { Preview, Sources } from '../../../src/modules/proactive-intelligence/application/Ports.js';
import { defaults, personal } from '../../../src/modules/proactive-intelligence/domain/Insight.js';
import { defaultPolicy } from '../../../src/modules/proactive-intelligence/domain/reliability/Policy.js';
import { emptyContinuity } from '../../../src/modules/proactive-intelligence/domain/continuity/Continuity.js';
import * as alerts from '../../../src/modules/proactive-intelligence/infrastructure/persistence/db/knex/migrations/insights/20261214000400_insight_alerts.js';
import { memoryRules } from '../../../src/modules/proactive-intelligence/domain/MemoryRules.js';
import { KnexInsightRepository } from '../../../src/modules/proactive-intelligence/infrastructure/persistence/KnexInsightRepository.js';
import { startAutonomousSoakInfrastructure } from '../runs/AutonomousSoakInfrastructure.js';

const upgrade = [
  '20261214000100_insight_controls.ts',
  '20261214000200_open_commitment_indexes.ts',
  '20261214000300_insight_continuity.ts',
  '20261214000400_insight_alerts.ts',
  '20261214000500_situation_investigations.ts',
];
const migrations = fg
  .sync(
    [
      'core/infrastructure/persistence/db/knex/migrations/*/*.ts',
      'modules/*/infrastructure/persistence/db/knex/migrations/*/*.ts',
    ],
    {
      cwd: fileURLToPath(new URL('../../../src/', import.meta.url)),
      absolute: true,
    },
  )
  .sort((a, b) => basename(a).localeCompare(basename(b)));

function history(upgraded: boolean) {
  const migrationSource: Knex.MigrationSource<string> = {
    getMigrations: async () =>
      migrations.filter(
        (path) => basename(path) < upgrade[0] || (upgraded && upgrade.includes(basename(path))),
      ),
    getMigrationName: (path) => basename(path),
    getMigration: (path) => import(pathToFileURL(path).href),
  };
  return { migrationSource };
}

async function schema(db: Knex, upgraded: boolean) {
  assert.equal(await db.schema.hasColumn('insight_intents', 'remindAt'), upgraded);
  assert.equal(await db.schema.hasColumn('insight_accounts', 'continuity'), upgraded);
  assert.equal(await db.schema.hasColumn('insight_items', 'alert'), upgraded);
  assert.equal(await db.schema.hasTable('insight_learning'), upgraded);
  assert.equal(await db.schema.hasColumn('insight_reservations', 'comparison'), upgraded);
  assert.equal(await db.schema.hasColumn('insight_initiative_receipts', 'effectFingerprint'), upgraded);
  const indexes = ['learned_open_commitments', 'memory_pledge_candidates'];
  const present =
    db.client.dialect === 'postgresql'
      ? await db('pg_indexes').where('schemaname', 'public').whereIn('indexname', indexes).pluck('indexname')
      : await db('sqlite_master').where('type', 'index').whereIn('name', indexes).pluck('name');
  assert.deepEqual(present.sort(), upgraded ? indexes : []);
}

const owners = Array.from({ length: 240 }, (_, index) => 'worker-owner-' + index);
const observationsPerOwner = 125;
const previousOwner = 'legacy-account';
const fingerprint = 'a'.repeat(64);

async function seed(db: Knex, now: number) {
  await db('users').insert([...owners, previousOwner].map((id) => ({ id })));
  const repo = new KnexInsightRepository(db);
  const old = { ...defaults(), revision: 1, enabled: true, paused: true, sources: ['memory'] };
  delete old.shadow;
  delete old.reflectOnFeedback;
  delete old.respectAvailability;
  delete old.focusUntil;
  assert(await repo.save(await repo.account(previousOwner), old, now));
  await db.batchInsert(
    'insight_accounts',
    owners.map((userId) => ({
      userId,
      settings: JSON.stringify({ ...old, paused: false }),
      since: now - 60_000,
      requested: now,
      due: now,
      revision: 1,
      enabled: true,
      grantedAt: JSON.stringify({ memory: now - 60_000 }),
    })),
    100,
  );
  const itemId = randomUUID();
  await db('insight_items').insert({
    id: itemId,
    userId: previousOwner,
    fingerprint,
    digest: fingerprint,
    revision: 1,
    state: 'active',
    seen: false,
    createdAt: now,
    updatedAt: now,
    expires: now + 3_600_000,
  });
  const preview: Preview = {
    id: randomUUID(),
    itemId,
    userId: previousOwner,
    revision: 1,
    epoch: 1,
    action: 'draft',
    expires: now + 600_000,
    used: false,
  };
  await repo.preview(preview);
  await db('insight_action_bindings').insert({ id: preview.id, binding: fingerprint });
  await db('insight_initiative_receipts').insert({
    id: randomUUID(),
    itemId,
    userId: previousOwner,
    action: 'draft',
    status: 'completed',
    at: now,
    dispatchHash: fingerprint,
  });
  // Build the new indexes over existing data, before running any worker query.
  const records = owners.flatMap((userId) =>
    Array.from({ length: observationsPerOwner }, (_, index) => ({
      id: randomUUID(),
      userId,
      contentHash: randomUUID(),
      content: index ? 'Synthetic neutral record ' + index : 'I will rehearse the presentation tomorrow.',
    })),
  );
  await db.batchInsert('memories', records, 200);
  return preview;
}

async function preserved(db: Knex, preview: Preview) {
  const repo = new KnexInsightRepository(db);
  const account = await repo.account(previousOwner);
  assert.equal(account.settings.paused, true);
  assert.equal(account.settings.shadow, false);
  assert.equal(account.settings.respectAvailability, false);
  assert.equal(account.settings.reflectOnFeedback, false);
  assert.equal(account.settings.focusUntil, null);
  assert.deepEqual(account.settings.sources, ['memory']);
  assert.equal((await repo.item(previousOwner, preview.itemId))?.digest, fingerprint);
  assert.equal((await repo.intent(previousOwner, preview.id))?.action, preview.action);
  const binding = await db('insight_action_bindings').where({ id: preview.id }).first();
  assert.equal(binding?.binding, fingerprint);
  const receipt = await db('insight_initiative_receipts').where({ itemId: preview.itemId }).first();
  assert.equal(receipt?.dispatchHash, fingerprint);
  const [count] = await db('memories').whereIn('userId', owners).count({ total: '*' });
  assert.equal(Number(count.total), owners.length * observationsPerOwner);
  if (db.client.dialect === 'sqlite3') assert.deepEqual(await db.raw('PRAGMA foreign_key_check'), []);
}

async function exerciseAlertRollback(db: Knex, now: number) {
  const userId = 'z-alert-owner';
  const taskId = randomUUID();
  await db('users').insert({ id: userId });
  const settings = {
    ...defaults(),
    revision: 1,
    enabled: true,
    sources: ['memory', 'learned', 'activity'],
    reliability: {
      ...defaultPolicy(),
      autoReminders: true,
      learnOutcomes: true,
      priorities: ['Release blockers'],
    },
  };
  const continuity = {
    ...emptyContinuity(),
    rememberFeedback: true,
    tuning: [{ ...personal, kind: 'meeting', raise: true }],
    goals: [
      { id: randomUUID(), title: 'Prepare review', state: 'active', ...personal, changedAt: now, steps: [] },
    ],
  };
  await db('insight_accounts').insert({
    userId,
    settings: JSON.stringify(settings),
    enabled: true,
    since: now,
    due: now,
    requested: now,
    revision: 1,
    grantedAt: JSON.stringify({ memory: now, autoReminders: now }),
    continuity: JSON.stringify(continuity),
    lease: randomUUID(),
    leaseUntil: now + 30_000,
  });
  await db('task_definitions').insert({
    id: taskId,
    userId,
    status: 'active',
    triggerType: 'once',
    executionMode: 'prompt',
    conversationRoutingPolicy: 'new',
    deliveryChannels: '[]',
    schedule: '{}',
    payload: '{}',
    nextTriggerAt: new Date(now + 60_000),
  });
  const states = [
    { acknowledged: true },
    { task: { id: taskId, stage: 'scheduled' } },
    { attempts: 1 },
    { deadline: new Date(now + 60_000).toISOString() },
  ];
  const items = states.map((state, index) => ({
    id: randomUUID(),
    userId,
    revision: 1,
    state: 'active',
    seen: false,
    createdAt: now,
    updatedAt: now,
    expires: now + 60_000,
    fingerprint: String(index).repeat(64),
    digest: fingerprint,
    alert: JSON.stringify(state),
  }));
  await db('insight_items').insert(items);
  await db('insight_learning').insert(
    ['outcome_useful', 'fewer'].map((reason, index) => ({
      id: items[index].id,
      userId,
      reason,
      kind: 'commitment',
      source: 'memory',
      ranked: true,
      at: now,
      expires: now + 60_000,
    })),
  );
  await db('insight_deliveries').insert({
    id: randomUUID(),
    userId,
    itemId: items[0].id,
    revision: 1,
    epoch: 1,
    briefing: false,
    created: now,
  });
  await alerts.down(db);
  assert.equal(await db.schema.hasColumn('insight_items', 'alert'), false);
  const row = await db('insight_accounts').where({ userId }).first();
  assert.equal(row.revision, 2);
  assert.equal(row.lease, null);
  assert.equal(Boolean(row.enabled), false);
  assert.equal(JSON.parse(row.settings).paused, true);
  assert.equal(JSON.parse(row.settings).reliability, undefined);
  assert.deepEqual(JSON.parse(row.grantedAt), { memory: now });
  assert.deepEqual(JSON.parse(row.continuity).goals, continuity.goals);
  assert.equal(JSON.parse(row.continuity).tuning, undefined);
  assert.deepEqual(await db('insight_learning').where({ userId }).pluck('reason'), ['fewer']);
  assert.deepEqual(await db('insight_deliveries').where({ userId }), []);
  for (const [index, item] of items.entries()) {
    const record = await db('insight_items').where({ id: item.id }).first();
    assert.equal(Boolean(record.seen), index !== 3);
    assert.equal(record.revision, index === 3 ? 1 : 2);
  }
  await alerts.up(db);
  const account = await new KnexInsightRepository(db).account(userId);
  assert.equal(account.settings.reliability?.autoReminders, undefined);
  assert.equal(account.settings.paused, true);
  assert.equal((await db('task_definitions').where({ id: taskId }).first()).status, 'active');
  await db('task_definitions').where({ id: taskId }).del();
  await db('users').where({ id: userId }).del();
  console.log(
    'PASS',
    db.client.dialect,
    'alert rollback, no repeat, no restored grants, existing tasks preserved',
  );
}

async function exerciseRollback(db: Knex, legacy: Preview, now: number) {
  const repo = new KnexInsightRepository(db);
  assert.equal((await repo.intent(previousOwner, legacy.id))?.remindAt, null);
  const timed: Preview = {
    ...legacy,
    id: randomUUID(),
    action: 'create_reminder',
    remindAt: new Date(now + 120_000).toISOString(),
  };
  await repo.preview(timed);
  await db('insight_action_bindings').insert({ id: timed.id, binding: fingerprint });
  await db('insight_initiative_receipts')
    .where({ itemId: legacy.itemId })
    .update({ effectFingerprint: fingerprint });
  assert.equal((await repo.intent(previousOwner, timed.id))?.remindAt, timed.remindAt);
  // Place held owners on both sides of the rollback's 200-account cursor.
  const ordered = await db('insight_accounts').where({ enabled: true }).orderBy('userId').pluck('userId');
  const held = [ordered[0], ordered[199], ordered[200], ordered.at(-1)];
  const modes = [
    { shadow: true },
    { respectAvailability: true },
    { focusUntil: new Date(now + 3_600_000).toISOString() },
    { shadow: true, respectAvailability: true },
  ];
  for (const [index, userId] of held.entries()) {
    const owner = await repo.account(userId);
    assert(await repo.save(owner, { ...owner.settings, revision: 2, ...modes[index] }, now));
    assert(await repo.claim(userId, randomUUID(), now));
  }
  const [, reverted] = await db.migrate.rollback(history(true));
  assert.deepEqual(reverted, [...upgrade].reverse());
  await schema(db, false);
  await preserved(db, legacy);
  assert.equal(
    await repo.intent(previousOwner, timed.id),
    undefined,
    'Never turn a timed intent into a default reminder',
  );
  assert.equal(await db('insight_action_bindings').where({ id: timed.id }).first(), undefined);
  const disabled = await db('insight_accounts').where({ enabled: false }).orderBy('userId');
  assert.deepEqual(
    disabled.map((row): string => row.userId).sort((a, b) => a.localeCompare(b)),
    [...held, previousOwner].sort((a, b) => a.localeCompare(b)),
  );
  for (const row of disabled.filter((account) => account.userId !== previousOwner)) {
    assert.equal(row.lease, null);
    assert.equal(row.leaseUntil, null);
    assert.equal(row.revision, 3);
    assert.equal(JSON.parse(row.settings).paused, true);
  }
  const [, reapplied] = await db.migrate.latest(history(true));
  assert.deepEqual(reapplied, upgrade);
  await schema(db, true);
  await preserved(db, legacy);
  assert.equal(await repo.intent(previousOwner, timed.id), undefined);
  for (const userId of held) {
    const owner = await repo.account(userId);
    assert.equal(owner.settings.paused, true);
    assert.equal(await repo.claim(userId, randomUUID(), now), false);
    assert(await repo.save(owner, { ...defaults(), enabled: true, revision: 4, sources: ['memory'] }, now));
  }
}

const workerConfig = {
  enabled: true,
  memoryEnabled: true,
  shadow: false,
  actionsEnabled: false,
  model: '',
  dailyModelLimit: 0,
  dailyNotificationLimit: 0,
  reconcileIntervalMs: 900_000,
};

function provider(db: Knex, calls: Map<string, number>, unexpected: string[]): Sources {
  const predicate = savedPledgePredicate(db.client.dialect === 'postgresql');
  return {
    catalog: () => Promise.resolve([]),
    destinations: () => Promise.resolve([personal]),
    valid: () => Promise.resolve(true),
    collect: async ({ userId }, scope, now) => {
      calls.set(userId, (calls.get(userId) ?? 0) + 1);
      await sleep(15);
      const rows = await db('memories')
        .select('id', 'content')
        .where({ userId, projectId: null })
        .whereRaw(predicate)
        .orderBy('updatedAt', 'desc')
        .orderBy('createdAt', 'desc')
        .orderBy('id')
        .limit(20);
      return memoryRules(
        rows.map(({ id, content }) => ({ id, quote: content, observed: now, basis: 'saved' as const })),
        scope,
        now,
        'UTC',
      );
    },
    voiceAllowed: () => Promise.resolve(false),
    channels: () => Promise.resolve({ toast: false, push: false }),
    notify: async () => {
      unexpected.push('notification');
    },
    investigate: async () => {
      unexpected.push('investigate');
      return '';
    },
    rank: async () => {
      unexpected.push('model');
      return [];
    },
  };
}

function observe(repo: KnexInsightRepository, start: number, commits: Map<string, number>) {
  const sync = repo.sync.bind(repo);
  repo.sync = async (...args) => {
    const result = await sync(...args);
    const [account, , rows] = args;
    if (result && rows.length === 1) {
      assert(!commits.has(account.userId), 'duplicate commit');
      commits.set(account.userId, performance.now() - start);
    }
    return result;
  };
}

async function drain(workers: InsightWorker[], repo: KnexInsightRepository, clock: () => number) {
  for (let sweep = 0; sweep < 8; sweep++) {
    await Promise.all(workers.map((worker) => worker.sweep()));
    if (!(await repo.due(clock())).length) return;
  }
  assert.fail('Bounded drain did not finish');
}

function report(db: Knex, label: string, commits: Map<string, number>) {
  const latencies = [...commits.values()].sort((a, b) => a - b);
  const p95 = Math.ceil(latencies[Math.ceil(latencies.length * 0.95) - 1]);
  const max = Math.ceil(latencies.at(-1)!);
  assert(p95 < 60_000);
  console.log('PASS', db.client.dialect, label, commits.size, 'p95 ms', p95, 'max ms', max);
}

async function runWorkers(db: Knex, recovering: boolean) {
  const calls = new Map<string, number>();
  const unexpected: string[] = [];
  const commits = new Map<string, number>();
  const sources = provider(db, calls, unexpected);
  const primary = new KnexInsightRepository(db);
  const replacement = new KnexInsightRepository(db);
  const abandoned = owners.slice(0, 24);
  const now = Date.now();
  let advance = 0;
  const clock = () => Date.now() + advance;
  if (recovering) {
    for (const id of abandoned) {
      await primary.request(id, now);
      assert(await primary.claim(id, randomUUID(), now));
      assert.equal(await replacement.claim(id, randomUUID(), now + 119_999), false);
    }
    // Advance only the injected worker clock. Recovery timings exclude the 120 second lease itself.
    advance = 120_001;
    assert.equal((await replacement.due(clock())).length, 16);
  }
  const expected = recovering ? abandoned : owners;
  const start = performance.now();
  const workers = [primary, replacement].map((repo) => {
    observe(repo, start, commits);
    return new InsightWorker(repo, sources, workerConfig, clock);
  });
  await drain(workers, primary, clock);
  assert.deepEqual(
    [...commits.keys()].sort((a, b) => a.localeCompare(b)),
    [...expected].sort((a, b) => a.localeCompare(b)),
  );
  await Promise.all(workers.map((worker) => worker.sweep()));
  assert.deepEqual(unexpected, []);
  assert.equal(calls.size, expected.length);
  for (const userId of expected) assert.equal(calls.get(userId), 1, 'duplicate scan on immediate replay');
  const rows = await db('insight_items').whereIn('userId', owners).select('userId', 'id', 'state');
  assert.equal(rows.length, owners.length);
  assert.equal(new Set(rows.map(({ userId }) => userId)).size, owners.length);
  assert(rows.every(({ state }) => state === 'active'));
  assert.equal(await replacement.item(previousOwner, rows[0].id), undefined);
  const failed = await db('insight_accounts')
    .whereIn('userId', owners)
    .where((q) => q.whereNotNull('lease').orWhere({ failed: true }));
  assert.equal(failed.length, 0);
  report(db, recovering ? 'expired leases' : 'worker burst', commits);
}

async function concurrentDevices(db: Knex) {
  const clients = Array.from({ length: 16 }, () => new KnexInsightRepository(db));
  const [first] = clients;
  const now = Date.now();
  const owner = await first.account(owners[0]);
  const other = await first.account(owners[1]);
  const [card] = await first.items(owner.userId, personal);
  const preferenceWrites = await Promise.all(
    clients.map((repo, index) =>
      repo.save(owner, { ...owner.settings, dailyLimit: index % 3, revision: owner.revision + 1 }, now),
    ),
  );
  assert.equal(preferenceWrites.filter(Boolean).length, 1);
  const saved = await first.account(owner.userId);
  assert.equal(saved.revision, owner.revision + 1);
  assert.equal(await first.reserve(owner.userId, owner.revision, 'stale', 'alert:today', 1, now, 0), false);
  const feedback = await Promise.all(
    clients.map((repo) =>
      repo.feedback({ ...card, seen: true, revision: card.revision + 1, updatedAt: now }, card.revision),
    ),
  );
  assert.equal(feedback.filter(Boolean).length, 1);
  const preview: Preview = {
    userId: owner.userId,
    itemId: card.id,
    revision: card.revision + 1,
    id: randomUUID(),
    epoch: saved.revision,
    action: 'create_reminder',
    remindAt: new Date(now + 120_000).toISOString(),
    expires: now + 60_000,
    used: false,
  };
  await first.preview(preview);
  assert.equal(await first.intent(other.userId, preview.id), undefined);
  const consumed = await Promise.all(clients.map((repo) => repo.consume(preview, now)));
  assert.equal(consumed.filter(Boolean).length, 1);
  for (const [bucket, limit] of [
    ['model', 2],
    ['alert', 1],
  ] as const) {
    const allowed = await Promise.all(
      clients.map((repo, index) =>
        repo.reserve(owner.userId, saved.revision, bucket + index, bucket + ':today', limit, now, 0),
      ),
    );
    assert.equal(allowed.filter(Boolean).length, limit);
    assert(await first.reserve(other.userId, other.revision, bucket + '0', bucket + ':today', limit, now, 0));
  }
  assert.deepEqual(await first.account(other.userId), other);
  console.log(
    'PASS',
    db.client.dialect,
    clients.length,
    'concurrent clients, revision, feedback, approvals and budgets',
  );
}

async function run(db: Knex) {
  try {
    const [, previous] = await db.migrate.latest(history(false));
    await schema(db, false);
    console.log('PASS previous migrations', db.client.dialect, previous.length);
    const now = Date.now();
    const legacy = await seed(db, now);
    const start = performance.now();
    const [, applied] = await db.migrate.latest(history(true));
    assert.deepEqual(applied, upgrade);
    await schema(db, true);
    console.log('PASS upgrade ms', db.client.dialect, Math.ceil(performance.now() - start));
    await preserved(db, legacy);
    await exerciseAlertRollback(db, now);
    await exerciseRollback(db, legacy, now);
    console.log('PASS rollback and re-upgrade', db.client.dialect);
    await runWorkers(db, false);
    await runWorkers(db, true);
    await concurrentDevices(db);
  } finally {
    await db.destroy();
  }
}

async function sqlite() {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-insight-upgrade-'));
  try {
    const db = knex({
      client: 'better-sqlite3',
      connection: { filename: join(directory, 'owned.sqlite') },
      useNullAsDefault: true,
    });
    await db.raw('PRAGMA foreign_keys = ON');
    await db.raw('PRAGMA journal_mode = WAL');
    await run(db);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}

async function postgres() {
  const resources = await startAutonomousSoakInfrastructure();
  try {
    const env = resources.environment;
    await run(
      knex({
        client: 'pg',
        connection: {
          host: '127.0.0.1',
          port: resources.evidence.postgresPort,
          database: resources.evidence.database,
          user: env.POSTGRES_USER,
          password: env.POSTGRES_PASSWORD,
        },
        pool: { min: 0, max: 10 },
      }),
    );
  } finally {
    await resources.stop();
  }
}

await sqlite();
if (!process.argv.includes('--sqlite-only')) await postgres();
