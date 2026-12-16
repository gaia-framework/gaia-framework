import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import knex from 'knex';
import { ContextService, selectContext } from '../../application/ContextService.js';
import { time, type Assignment } from '../../domain/Assignment.js';
import { ContextStore } from './ContextStore.js';
import { up, down } from './db/knex/migrations/delegations/20261215000002_context.js';

async function fixture() {
  const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  const owner = randomUUID();
  const session = randomUUID();
  const projectId = randomUUID();
  const deviceSessionId = randomUUID();
  const clock = { now: Date.parse('2027-02-10T10:12:00Z') };
  const source = { allow: true, detail: 'PR open', calls: 0, delay: 0 };
  await db.raw('PRAGMA foreign_keys = ON');
  await db.schema.createTable('users', (t) => t.string('id').primary());
  await db('users').insert({ id: owner });
  await up(db);
  const store = new ContextStore(db);
  const assignment: Assignment = {
    id: randomUUID(),
    objective: 'Private release',
    projectId,
    permission: 'review',
    status: 'paused',
    expiresAt: time(clock.now + 100_000),
    createdAt: time(clock.now),
    updatedAt: time(clock.now),
    revision: 3,
    steps: [{ label: 'Confirm tests', kind: 'manual', status: 'confirmed', detail: 'Owner confirmed' }],
    events: [],
    requests: [],
    detail: '',
    failures: 0,
  };
  const service = new ContextService(
    store,
    {
      capabilities: { enabled: true, mode: 'observe', context: true, maxSteps: 16 },
      async read() {
        clock.now += source.delay;
        return assignment;
      },
      async authorized() {},
      proof: {
        async observe(_owner, _assignment, labels) {
          source.calls++;
          clock.now += source.delay;
          return new Map(source.allow ? [[labels[0], { done: false, detail: source.detail }]] : []);
        },
      },
    },
    () => clock.now,
  );
  const signal = {
    deviceSessionId,
    sequence: 1,
    purpose: 'plan' as const,
    observedAt: time(clock.now),
    projectId,
  };
  const plan = { ...signal, assignmentId: assignment.id, revision: 3 };
  const claim = (r: { selectionId: string }) => ({ deviceSessionId, selectionId: r.selectionId, projectId });
  const url = 'https://github.com/org/repo/pull/12?secret=redacted#fragment';
  return { db, owner, session, clock, signal, store, service, assignment, claim, plan, url, source };
}

describe('Explicit selection receipts', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => {
    f = await fixture();
  });
  afterEach(async () => {
    await f.db.destroy();
  });

  it('limits resolution to one requester and never inherits an action, status, permission or evidence', async () => {
    const { service, owner, session, plan, claim } = f;
    const selection = claim(await service.select(owner, session, plan));
    await assert.rejects(service.resolve(owner, 'another', selection), { statusCode: 404 });
    await assert.rejects(service.resolve(owner, session, { ...selection, deviceSessionId: randomUUID() }), {
      statusCode: 404,
    });
    await assert.rejects(service.resolve('different', session, selection), { statusCode: 404 });
    const results = await Promise.allSettled([
      service.resolve(owner, session, selection),
      service.resolve(owner, session, selection),
    ]);
    assert.deepEqual(
      results.filter((r) => r.status === 'fulfilled'),
      [{ status: 'fulfilled', value: { objective: 'Private release', steps: ['Confirm tests'] } }],
    );
    assert.equal((await f.db('delegation_selections').first()).sealed, null);
  });

  it('rejects stale, duplicate and superseded signals, and keeps the replay watermark after clear', async () => {
    const { service, owner, session, plan, claim, clock, store } = f;
    await assert.rejects(service.select(owner, undefined, plan), { statusCode: 404 });
    await assert.rejects(service.select(owner, session, { ...plan, observedAt: time(clock.now + 6000) }), {
      statusCode: 409,
    });
    const first = claim(await service.select(owner, session, plan));
    const second = claim(await service.select(owner, session, { ...plan, sequence: 2 }));
    await assert.rejects(service.resolve(owner, session, first), { statusCode: 404 });
    assert.equal((await service.clear(owner, session, second)).cleared, true);
    await assert.rejects(service.resolve(owner, session, second), { statusCode: 404 });
    await assert.rejects(service.select(owner, session, plan), { statusCode: 409 });
    clock.now += 60_000;
    await store.purge(clock.now);
    await assert.rejects(service.select(owner, session, plan), { statusCode: 409 });
    assert.equal(await f.db('delegation_selections').first(), undefined);
  });

  it('fails closed on changed revision, destination mismatch or expiration', async () => {
    const { service, owner, session, plan, claim, clock, assignment } = f;
    const first = claim(await service.select(owner, session, plan));
    await assert.rejects(service.resolve(owner, session, { ...first, projectId: randomUUID() }), {
      statusCode: 404,
    });
    const second = claim(await service.select(owner, session, { ...plan, sequence: 2 }));
    assignment.revision++;
    await assert.rejects(service.resolve(owner, session, second), { statusCode: 409 });
    const last = claim(await service.select(owner, session, { ...plan, sequence: 3, revision: 4 }));
    clock.now += 60_000;
    await assert.rejects(service.resolve(owner, session, last), { statusCode: 404 });
  });

  it('never extends a selection while waiting for a slow assignment or GitHub response', async () => {
    const { service, owner, session, signal, url, plan, claim, clock, source } = f;
    const choice = claim(await service.select(owner, session, plan));
    source.delay = 60_000;
    await assert.rejects(service.resolve(owner, session, choice), { statusCode: 404 });
    source.delay = 0;
    const next = { ...signal, url, sequence: 2, observedAt: time(clock.now) };
    const link = claim(await service.select(owner, session, next));
    clock.now += 59_900;
    source.delay = 101;
    await assert.rejects(service.resolve(owner, session, link), { statusCode: 404 });
    await assert.rejects(service.resolve(owner, session, link), { statusCode: 404 });
  });

  it('only verifies canonical authorized references and rechecks the grant and proof', async () => {
    const { service, owner, session, signal, url, claim, source, db } = f;
    assert.equal(selectContext.safeParse({ ...signal, url, fresh: true }).success, false);
    for (const bad of [
      'http://127.0.0.1/private',
      'https://github.com@evil.example/a/b/pull/1',
      url.replace('/pull/', '/issues/'),
    ]) {
      await assert.rejects(service.select(owner, session, { ...signal, url: bad }), { statusCode: 400 });
    }
    assert.equal(source.calls, 0);
    const receipt = await service.select(owner, session, { ...signal, url });
    assert.equal(receipt.title, 'pr org/repo#12');
    const row = JSON.stringify(await db('delegation_selections').first());
    for (const hidden of ['redacted', 'org/repo', 'github', receipt.selectionId, session])
      assert.ok(!row.includes(hidden));
    source.allow = false;
    await assert.rejects(service.resolve(owner, session, claim(receipt)), { statusCode: 404 });
    source.allow = true;
    const next = claim(await service.select(owner, session, { ...signal, url, sequence: 2 }));
    source.detail = 'Changed revision';
    await assert.rejects(service.resolve(owner, session, next), { statusCode: 409 });
    const release = 'https://github.com/org/repo/releases/tag/v1.2.0';
    const latest = claim(await service.select(owner, session, { ...signal, url: release, sequence: 3 }));
    assert.deepEqual(await service.resolve(owner, session, latest), { steps: ['release org/repo v1.2.0'] });
    await db('users').where({ id: owner }).delete();
    assert.equal(await db('delegation_selections').first(), undefined);
    await down(db);
    await up(db);
  });
});
