import assert from 'node:assert/strict';
import knex, { type Knex } from 'knex';
import { up, down } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20261030000100_add_run_context_media.js';
import { KnexRunMediaArchiveRepository } from '../../../src/core/infrastructure/persistence/repositories/runs/KnexRunMediaArchiveRepository.js';
import type { MediaReferenceRecorder } from '../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';

describe('Run media archive persistence', () => {
  let db: Knex;
  const authority = { runId: 'run', ownerId: 'lease' };
  let refs: MediaReferenceRecorder;
  let failReference: boolean;
  const record = { runId: 'run', id: 'a'.repeat(64), format: 'responses:1', media: { type: 'image' as const, mediaId: 'media' }, protectedTemplate: ['encrypted'] };

  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.raw('PRAGMA foreign_keys = ON');
    await db.schema.createTable('runs', t => { t.uuid('id').primary(); t.string('status'); t.timestamp('cancelRequestedAt'); });
    await db.schema.createTable('run_processing_leases', t => { t.uuid('runId').primary(); t.string('ownerId'); t.timestamp('expiresAt'); });
    await db.schema.createTable('test_references', t => { t.string('ownerType'); t.string('ownerId'); t.text('value'); });
    await db('runs').insert({ id: 'run', status: 'running' });
    await db('run_processing_leases').insert({ ...authority, expiresAt: new Date(Date.now() + 60000) });
    await up(db);
    failReference = false;
    refs = { addReferences: async (trx, ownerType, ownerId, value) => {
      if (failReference) throw new Error('Reference failed');

      await trx('test_references').insert({ ownerType, ownerId, value: JSON.stringify(value) });
    } } as MediaReferenceRecorder;
  });
  afterEach(async () => { await db.destroy(); });
  it('atomically pins originals, remains immutable, paginates and survives repository recreation', async () => {
    const repository = new KnexRunMediaArchiveRepository(db, refs);

    await repository.put(record, authority);
    await repository.put({ ...record, protectedTemplate: ['different'] }, authority);

    const restarted = new KnexRunMediaArchiveRepository(db, refs);

    assert.deepEqual(await restarted.get('run', record.id), record);
    assert.equal((await db('test_references')).length, 1);
    assert.equal((await restarted.list('run')).length, 1);
    assert.deepEqual(await restarted.list('run', record.id), []);
    assert.equal(await restarted.get('other', record.id), null);
  });
  it('rolls back failed reference registration and rejects stale or cancelled owners', async () => {
    const repository = new KnexRunMediaArchiveRepository(db, refs);

    failReference = true;
    await assert.rejects(repository.put(record, authority), /Reference failed/);
    assert.equal(await repository.get('run', record.id), null);
    failReference = false;
    await assert.rejects(repository.put(record, { ...authority, ownerId: 'stale' }));
    await db('runs').update({ cancelRequestedAt: new Date() });
    await assert.rejects(repository.put(record, authority));
  });
  it('protects populated archives from destructive rollback; empty migration can be reapplied', async () => {
    const repository = new KnexRunMediaArchiveRepository(db, refs);

    await down(db);
    await up(db);
    await repository.put(record, authority);
    await assert.rejects(down(db), /must be preserved/);
    assert.deepEqual(await repository.get('run', record.id), record);
    await db('runs').where({ id: 'run' }).del();
    assert.equal(await repository.get('run', record.id), null);
  });
});
