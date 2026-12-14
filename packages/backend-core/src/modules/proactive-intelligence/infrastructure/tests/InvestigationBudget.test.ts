import { strict as assert } from 'node:assert';
import knex from 'knex';
import { day, defaults } from '../../domain/Insight.js';
import { emptyContinuity } from '../../domain/continuity/Continuity.js';
import { comparePassing, type Failure } from '../connected/github/Comparison.js';
import type { Reader } from '../connected/github/ReleaseChecks.js';
import { investigator } from '../persistence/InvestigationStore.js';
import * as initial from '../persistence/db/knex/migrations/insights/20261213000100_create_insights.js';
import * as migration from '../persistence/db/knex/migrations/insights/20261214000500_situation_investigations.js';

const source = 'github:fixture';
const userId = 'fixture';
const account = {
  userId,
  revision: 1,
  since: 1,
  due: 1,
  settings: { ...defaults(), enabled: true, investigate: true, sources: [source] },
  continuity: { ...emptyContinuity(), backgroundInvestigations: true, investigationLimit: 1 },
};
const now = Date.parse('2026-12-14T12:30Z');
const head = 'a'.repeat(40),
  parent = 'b'.repeat(40);
const failure: Failure = { head, id: 42, app: 5, name: 'compatibility', at: now };
const signal = new AbortController().signal;

describe('Read-only check comparisons', () => {
  it('pins both endpoints, rejects another check producer and never returns raw file names', async () => {
    const path = '/repos/demo/app';
    const result = {
      name: failure.name,
      head_sha: parent,
      app: { id: 5 },
      status: 'completed',
      conclusion: 'success',
      completed_at: new Date(now - 1).toISOString(),
    };
    const data = new Map<string, unknown>([
      [path + '/commits/' + head, { sha: head, parents: [{ sha: parent }] }],
      [path + '/commits/' + parent, { sha: parent, parents: [] }],
      [
        path + '/commits/' + parent + '/check-runs?filter=latest&per_page=100',
        { total_count: 1, check_runs: [result] },
      ],
      [
        path + '/compare/' + parent + '...' + head,
        { status: 'ahead', base_commit: { sha: parent }, files: [{ filename: 'private/package.json' }] },
      ],
    ]);
    const read: Reader = async (url, _, schema) => schema.parse(data.get(url));
    const check = () => comparePassing(path, failure, 'fixture', signal, read);
    assert.deepEqual(await check(), { base: parent, files: 1, dependencies: true });
    result.app.id++;
    assert.equal(await check(), undefined);
    result.app.id--;
    result.completed_at = new Date(now + 1).toISOString();
    assert.equal(await check(), undefined);
    result.completed_at = new Date(now - 1).toISOString();
    result.head_sha = head;
    assert.equal(await check(), undefined);
  });

  it('reserves once across workers, reuses a safe result, respects zero and rolls over after 24 hours', async () => {
    const db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    try {
      await db.schema.createTable('users', (t) => t.string('id').primary());
      await db('users').insert({ id: userId });
      await initial.up(db);
      await migration.up(db);
      await db('insight_accounts').insert({
        userId,
        settings: '{}',
        grantedAt: '{}',
        revision: 1,
        enabled: true,
        since: 1,
        due: 1,
        requested: 1,
      });
      let clock = now;
      let reads = 0;
      const check = investigator(db, account, source, signal, () => clock);
      const lookup = async () => {
        reads++;
        return { base: parent, files: 2, dependencies: true };
      };
      await Promise.all([check(failure, lookup), check(failure, lookup)]);
      assert.match((await check(failure, lookup))!, /cause remains unverified/);
      assert.equal(await check({ ...failure, id: 45 }, lookup), undefined);
      clock += day;
      assert.equal(
        await investigator(db, { ...account, revision: 2 }, source, signal, () => clock)(failure, lookup),
        undefined,
      );
      assert.equal(
        await investigator(
          db,
          { ...account, continuity: { ...account.continuity, investigationLimit: 0 } },
          source,
          signal,
          () => clock,
        )(failure, lookup),
        undefined,
      );
      assert.equal(reads, 1);
      assert(await check(failure, lookup));
      assert.equal(reads, 2);
      await migration.down(db);
      assert(!(await db.schema.hasColumn('insight_reservations', 'comparison')));
      await migration.up(db);
      assert.equal((await db('insight_reservations')).length, 1);
    } finally {
      await db.destroy();
    }
  });
});
