import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import knex from 'knex';
import type { WorkspaceRun } from '../../../../src/shared/domain/models/workspaces/WorkspaceRun.ts';
import { openLongevitySqlite } from '../../subagents/support/longevity/SubagentLongevitySqlite.ts';
import { assertLongevityOwnedGone, matchesLongevityContainerId, parseLongevityContainerInventory, requireLongevityWorkspaceInventory, saveLongevityFailureDatabase } from '../../../acceptance/deployment/SubagentLongevityEvidence.ts';
import { assertLongevityWorkspaceDeleted, waitForLongevityWorkspaceStopped } from '../../subagents/support/longevity/SubagentLongevityWorkspaces.ts';

describe('Durable longevity cleanup certification contracts', () => {
  it('refuses failed or absent standalone inventory instead of certifying zero workspaces', async () => {
    for (const invalid of ['failed', undefined, null, {}])
      await assert.rejects(assertLongevityOwnedGone('unused', [], invalid, 'standalone'), /inventory must be captured/);

    assert.deepEqual(requireLongevityWorkspaceInventory([]), []);
    assert.throws(() => requireLongevityWorkspaceInventory([{ id: 'missing-owned-identity' }]));
  });
  it('waits for an in-progress retained workspace stop without replaying reconciliation under its lease', async () => {
    const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });

    try {
      await db.schema.createTable('workspace_runs', table => {
        table.string('id');
        table.string('status');
        table.string('runnerId');
        table.string('lifecycleLeaseOwner');
        table.bigInteger('lifecycleLeaseExpiresAt');
      });
      await db('workspace_runs').insert({
        id: 'owned',
        status: 'retained',
        runnerId: 'owned-compute',
        lifecycleLeaseOwner: 'retaining-owner',
        lifecycleLeaseExpiresAt: Date.now() + 5000
      });
      const completing = delay(30).then(() => db('workspace_runs').where({ id: 'owned' }).update({ runnerId: null, lifecycleLeaseOwner: null }));
      const stopped = await waitForLongevityWorkspaceStopped(db, {
        getRun: async () => await db('workspace_runs').where({ id: 'owned' }).first() as WorkspaceRun,
        reconcileDurableRuns: async () => {
          throw new Error('An active retention owner must finish naturally');
        },
      }, 'owned', Date.now() + 2000);

      await completing;
      assert.equal(stopped.runnerId, null);
    } finally {
      await db.destroy();
    }
  });
  it('uses production reconciliation for retained compute after its prior lifecycle lease has ended', async () => {
    const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });

    try {
      await db.schema.createTable('workspace_runs', table => {
        table.string('id');
        table.string('status');
        table.string('runnerId');
        table.string('lifecycleLeaseOwner');
        table.bigInteger('lifecycleLeaseExpiresAt');
      });
      await db('workspace_runs').insert({ id: 'owned', status: 'retained', runnerId: 'owned-compute' });
      let reconciled = 0;
      const stopped = await waitForLongevityWorkspaceStopped(db, {
        getRun: async () => await db('workspace_runs').where({ id: 'owned' }).first() as WorkspaceRun,
        reconcileDurableRuns: async signal => {
          assert(signal && !signal.aborted);
          reconciled++;
          await db('workspace_runs').where({ id: 'owned' }).update({ runnerId: null });
        },
      }, 'owned', Date.now() + 2000);

      assert.equal(reconciled, 1);
      assert.equal(stopped.runnerId, null);
    } finally {
      await db.destroy();
    }
  });
  it('preserves a consistent standalone failure snapshot including committed WAL rows', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-longevity-backup-unit-'));
    const live = openLongevitySqlite(join(directory, 'candidate.sqlite'));

    try {
      live.pragma('journal_mode = WAL');
      live.pragma('wal_autocheckpoint = 0');
      live.exec('CREATE TABLE receipt (id INTEGER PRIMARY KEY, status TEXT NOT NULL)');
      live.prepare('INSERT INTO receipt VALUES (?, ?)').run(1, 'acknowledged');
      await saveLongevityFailureDatabase(directory, 'standalone');
      live.prepare('INSERT INTO receipt VALUES (?, ?)').run(2, 'later');
      const saved = openLongevitySqlite(join(directory, 'longevity-failure.sqlite'), { readonly: true, fileMustExist: true });

      try {
        assert.deepEqual(saved.prepare('SELECT * FROM receipt ORDER BY id').all(), [{ id: 1, status: 'acknowledged' }]);
        assert.equal(saved.pragma('integrity_check', { simple: true }), 'ok');
      } finally {
        saved.close();
      }
    } finally {
      live.close();
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('accepts the canonical deleted tombstone while refusing absence or live compute as deletion evidence', () => {
    assert.doesNotThrow(() => assertLongevityWorkspaceDeleted({ status: 'deleted' }));
    assert.throws(() => assertLongevityWorkspaceDeleted(null));
    assert.throws(() => assertLongevityWorkspaceDeleted({ status: 'retained' }));
    assert.throws(() => assertLongevityWorkspaceDeleted({ status: 'running' }));
    assert.throws(() => assertLongevityWorkspaceDeleted({ status: 'deleted', runnerId: 'still-present' }));
  });
  it('treats a truly empty Docker inventory as empty and rejects malformed evidence', () => {
    for (const empty of ['', '\n', ' \r\n\r\n'])
      assert.deepEqual(parseLongevityContainerInventory(empty), []);

    assert.deepEqual(parseLongevityContainerInventory('abcdef012345 unrelated\r\n\n'), [{ id: 'abcdef012345', name: 'unrelated' }]);

    for (const malformed of ['unrelated', 'not-an-id unrelated', 'abcdef012345 name extra'])
      assert.throws(() => parseLongevityContainerInventory(malformed));
  });
  it('matches only a complete owned ID or the exact standard Docker short ID', () => {
    const owned = 'abcdef012345' + '6'.repeat(52);

    assert(matchesLongevityContainerId(owned, owned));
    assert(matchesLongevityContainerId(owned, 'abcdef012345'));
    assert.equal(matchesLongevityContainerId(owned, 'abcdef012346'), false);
    assert.equal(matchesLongevityContainerId(owned, owned.slice(0, 13)), false);
    assert.throws(() => matchesLongevityContainerId(owned, ''));
    assert.throws(() => matchesLongevityContainerId('', 'abcdef012345'));
  });
});
