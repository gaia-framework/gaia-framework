import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import { up as createUsers } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as createMedia } from '../../../src/core/infrastructure/persistence/db/knex/migrations/media/20250623010922_create_media_table.js';
import { up as createReferences } from '../../../src/core/infrastructure/persistence/db/knex/migrations/media/20260809000100_create_media_references_table.js';
import { up, down } from '../../../src/core/infrastructure/persistence/db/knex/migrations/media/20261020002000_add_run_continuation_media_owner.js';
import { RunRecoveryRequiredError } from '../../../src/core/domain/errors/RunRecoveryRequiredError.js';
import { KnexRunContinuationRepository } from '../../../src/core/infrastructure/persistence/repositories/runs/KnexRunContinuationRepository.js';
import { KnexMediaReferenceRecorder } from '../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { KnexMediaDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexMediaDao.js';

for (const client of ['better-sqlite3', 'pg']) {
  const suite = client === 'pg' && process.env.GAIA_RUN_POSTGRES_MEDIA_TESTS !== 'true' ? describe.skip : describe;

  suite(`Run continuation media ownership migration (${client})`, function () {
    this.timeout(30_000);
    let db: Knex;
    let admin: Knex | undefined;
    let schema: string | undefined;
    let mediaId: string;

    beforeEach(async () => {
      if (client === 'pg') {
        const connection = process.env.POSTGRES_INTEGRATION_DATABASE_URL;
        assert(connection, 'Supply the disposable PostgreSQL integration database URL');
        admin = createKnex({ client, connection });
        schema = `continuation_media_${randomUUID().replaceAll('-', '')}`;
        await admin.raw('CREATE SCHEMA ??', [schema]);
        db = createKnex({ client, connection, searchPath: [schema] });
      } else {
        db = createKnex({ client, connection: { filename: ':memory:' }, useNullAsDefault: true });
        await db.raw('PRAGMA foreign_keys = ON');
      }

      await createUsers(db);
      await createMedia(db);
      await createReferences(db);
      mediaId = randomUUID();
      await db('users').insert({ id: 'fixture-owner' });
      await db('media').insert({ id: mediaId, userId: 'fixture-owner', type: 'file', mimeType: 'application/json',
        fileName: 'report.json', bucket: 'private', key: mediaId, contentHash: 'a'.repeat(64), fileSize: 2,
        origin: 'tool_output', status: 'ready', referenceState: 'pending_reference' });
      await insertReference('run_snapshot');
    });

    afterEach(async () => {
      await db?.destroy();
      if (admin && schema) await admin.raw('DROP SCHEMA ?? CASCADE', [schema]);
      await admin?.destroy();
      admin = undefined;
      schema = undefined;
    });

    function insertReference(ownerType: string) {
      return db('media_references').insert({ mediaId, ownerType, ownerId: ownerType,
        contentPath: '$', contentPathHash: 'b'.repeat(64) });
    }

    async function createRun() {
      const runId = randomUUID();
      const authority = { runId, ownerId: 'fixture-worker' };
      await db.schema.createTable('runs', table => {
        table.uuid('id').primary();
        table.string('userId').notNullable();
        table.string('status');
        table.uuid('triggerMessageId');
        table.timestamp('cancelRequestedAt').nullable();
      });
      await db.schema.createTable('run_processing_leases', table => {
        table.uuid('runId').primary();
        table.string('ownerId');
        table.timestamp('expiresAt');
      });
      await db.schema.createTable('run_continuations', table => {
        table.uuid('runId').primary();
        table.integer('revision');
        table.json('state');
        table.timestamp('updatedAt');
      });
      await db('runs').insert({ id: runId, userId: 'fixture-owner', status: 'running' });
      await db('run_processing_leases').insert({ ...authority, expiresAt: new Date(Date.now() + 60_000) });
      const repository = new KnexRunContinuationRepository(db, new KnexMediaReferenceRecorder());
      return { runId, authority, repository };
    }

    it('preserves existing references and saves published media with the fenced continuation', async () => {
      const previous = await db('media_references').select('*');
      await assert.rejects(insertReference('run_continuation'));
      await up(db);
      assert.deepEqual(await db('media_references').select('*'), previous);
      const { runId, authority, repository } = await createRun();
      const saved = await repository.save({ version: 1, revision: 0, runId, rounds: 3, compactions: 1,
        workingContext: [{ protected: 'opaque-provider-window' }] }, authority,
      [{ parts: [{ functionResponse: { response: { output: { artifacts: [{ type: 'file', mediaId }] } } } }] }]);

      assert.equal(saved.revision, 1);
      await repository.confirmUnchanged(authority, saved.revision);
      const confirmed = await repository.get(runId);
      assert.deepEqual(confirmed, { ...saved, revision: 2 });

      await assert.rejects(repository.confirmUnchanged(authority, saved.revision), RunRecoveryRequiredError);
      await assert.rejects(repository.save(saved, authority), RunRecoveryRequiredError);
      assert.equal((await db('media_references').where({ ownerType: 'run_continuation', ownerId: runId })).length, 1);
      await insertReference('image_edit');
      await insertReference('voice_recording');
      await assert.rejects(insertReference('unknown_owner'));
      await assert.rejects(insertReference('run_snapshot'), /unique|duplicate/i);
      await db('media').where({ id: mediaId }).del();
      assert.equal((await db('media_references')).length, 0, 'Media deletion must retain its cascading constraint');
    });

    async function createFrameRun() {
      await up(db);
      const { runId, authority, repository } = await createRun();
      const userId = 'fixture-owner';
      const contextPath = `users/${userId}/runs/${runId}/execution_working-context`;
      let index = 0;

      async function image(options: {
        userId?: string; path?: string; contentHash?: string; origin?: string; listedAt?: Date;
      } = {}) {
        const id = randomUUID();
        const contentHash = options.contentHash ?? 'c'.repeat(64);
        const fileName = `${index++}-${contentHash}.jpg`;
        await db('media').insert({
          id, userId: options.userId ?? userId, type: 'image', mimeType: 'image/jpeg', fileName,
          bucket: 'private', key: `${options.path ?? contextPath}/${fileName}`, contentHash, fileSize: 1024,
          origin: options.origin ?? 'uploaded', listedAt: options.listedAt ?? null,
          status: 'ready', referenceState: 'referenced',
        });
        return id;
      }

      const source = await image({ origin: 'tool_output', path: `users/${userId}/connected-devices/camera/captures` });
      async function saveContext(ids: string[]) {
        return repository.save({
          version: 1, revision: 0, runId, rounds: 3, compactions: 1, contextCountingSkips: 2,
          workingContext: [{ protected: 'opaque-provider-window' }],
        }, authority, ids.map(id => ({ type: 'input_image', mediaId: id })));
      }
      const pinned = () => db('media_references').where({ ownerType: 'run_continuation', ownerId: runId })
        .orderBy('mediaId').pluck('mediaId');
      return { runId, userId, repository, contextPath, image, source, saveContext, pinned };
    }

    it('claims only unlisted copies of the sampled frame created for this completed Run', async () => {
      const { runId, userId, repository, contextPath, image, source, saveContext, pinned } = await createFrameRun();
      await db('users').insert({ id: 'other-owner' });
      const copy = await image();
      const unreferenced = await image();
      const unrelated = [
        await image({ contentHash: 'd'.repeat(64) }),
        await image({ path: `users/${userId}/uploads` }),
        await image({ path: contextPath.replace(runId, randomUUID()) }),
        await image({ path: contextPath.replace('execution_', 'executionX') }),
        await image({ userId: 'other-owner' }),
        await image({ listedAt: new Date() }),
        await image({ origin: 'generated' }),
        await image({ origin: 'tool_output' }),
      ];
      // A provider data URL is stored under a new ID. The original need not appear in the continuation.
      const saved = await saveContext([copy, copy, ...unrelated]);
      await db('runs').where({ id: runId }).update({ status: 'completed' });
      const release = () => repository.releaseTransientMedia(runId, userId, [source]);

      const results = await Promise.all([release(), release()]);
      assert.deepEqual(results.flat(), [copy]);
      assert.deepEqual(await release(), []);
      assert.deepEqual(await pinned(), unrelated.sort());
      assert.deepEqual(await db('media').whereNot({ status: 'ready' }).select('id', 'status'),
        [{ id: copy, status: 'deletion_pending' }]);
      assert.equal((await db('media').where({ id: unreferenced }).first()).status, 'ready');
      assert.equal((await db('media').where({ id: source }).first()).status, 'ready');
      const { workingContext: _removed, ...retained } = saved;
      assert.deepEqual(await repository.get(runId), { ...retained, revision: saved.revision + 1 });
    });

    for (const ownerType of ['message', 'run_snapshot']) {
      it(`clears inline recovery data only for a verified transient ${ownerType} input`, async () => {
        const { runId, userId, repository, source, saveContext, pinned } = await createFrameRun();
        const triggerMessageId = randomUUID();
        const saved = await saveContext([]);
        await db('runs').where({ id: runId }).update({ status: 'completed', triggerMessageId });
        const release = () => repository.releaseTransientMedia(runId, userId, [source]);
        const reference = { mediaId: source, ownerType, contentPath: '$', contentPathHash: 'f'.repeat(64) };
        await db('media_references').insert({ ...reference, ownerId: randomUUID() });
        assert.deepEqual(await release(), []);
        assert.deepEqual(await repository.get(runId), saved, 'a frame in another run cannot authorize cleanup');

        const ownerId = ownerType === 'message' ? triggerMessageId : runId;
        await db('media_references').insert({ ...reference, ownerId });
        assert.deepEqual(await pinned(), []);
        assert.deepEqual(await release(), []);
        assert.deepEqual(await release(), []);
        const { workingContext: _removed, ...retained } = saved;
        assert.deepEqual(await repository.get(runId), { ...retained, revision: saved.revision + 1 });
        assert.ok(await db('media_references').where({ ...reference, ownerId }).first());
        assert.equal((await db('media').where({ id: source }).first()).status, 'ready');
      });
    }

    for (const format of ['inline', 'copy', 'direct']) {
      it(`keeps a frame saved during analysis and removes its ${format} recovery data`, async () => {
        const { runId, userId, repository, source, image, saveContext, pinned } = await createFrameRun();
        const media = new KnexMediaDao(db);
        const copies = format === 'copy' ? [await image()] : [];
        await saveContext(format === 'direct' ? [source] : copies);
        const triggerMessageId = randomUUID();
        await db('runs').where({ id: runId }).update({ triggerMessageId });
        await db('media_references').insert({
          mediaId: source, ownerType: 'message', ownerId: triggerMessageId,
          contentPath: '$', contentPathHash: 'f'.repeat(64),
        });
        const saved = await media.setMediaListed(source, userId, true);
        assert.ok(saved?.listedAt);
        await db('runs').where({ id: runId }).update({ status: 'completed' });

        assert.deepEqual(await repository.releaseTransientMedia(runId, userId, [source]), copies);
        assert.deepEqual(await pinned(), []);
        assert.equal((await repository.get(runId))?.workingContext, undefined);
        await db.transaction(trx => new KnexMediaReferenceRecorder().deleteReferences(trx, 'message', triggerMessageId));
        assert.equal(await media.claimMediaDeletion(source, userId, { unlistedOnly: true }), null);
        assert.deepEqual(await media.getMedia(source), saved);
        assert.equal((await media.claimMediaDeletion(source, userId))?.status, 'deletion_pending');
      });
    }

    it('respects a save between unpinning and deletion and rejects a save after deletion wins', async () => {
      const { runId, userId, repository, source, image, saveContext } = await createFrameRun();
      const other = await image({ origin: 'tool_output' });
      const media = new KnexMediaDao(db);
      await saveContext([source, other]);
      await db('runs').where({ id: runId }).update({ status: 'failed' });
      await repository.releaseTransientMedia(runId, userId, [source, other]);

      const cleanup = (id: string) => media.claimMediaDeletion(id, userId, { unlistedOnly: true });
      assert.ok((await media.setMediaListed(source, userId, true))?.listedAt);
      assert.equal(await cleanup(source), null);
      assert.equal((await media.getMedia(source))?.status, 'ready');
      assert.equal((await cleanup(other))?.status, 'deletion_pending');
      assert.equal(await media.setMediaListed(other, userId, true), null);
      assert.equal((await cleanup(other))?.status, 'deletion_pending');
    });

    it('leaves deletion of a directly referenced original to the caller after its last pin is released', async () => {
      const { runId, userId, repository, source, saveContext, pinned } = await createFrameRun();
      await saveContext([source]);
      await db('runs').where({ id: runId }).update({ status: 'completed' });

      assert.deepEqual(await repository.releaseTransientMedia(runId, userId, [source]), []);
      assert.deepEqual(await pinned(), []);
      assert.equal((await db('media').where({ id: source }).first()).status, 'ready');
      assert.equal((await repository.get(runId))?.workingContext, undefined);
    });

    it('detaches the original and shared copies on failure without claiming media used by other owners', async () => {
      const { runId, userId, repository, image, source, saveContext, pinned } = await createFrameRun();
      const snapshotCopy = await image();
      const sharedCopy = await image();
      await saveContext([source, snapshotCopy, sharedCopy]);
      const otherOwners = [
        { mediaId: source, ownerType: 'message', ownerId: randomUUID() },
        { mediaId: snapshotCopy, ownerType: 'run_snapshot', ownerId: runId },
        { mediaId: sharedCopy, ownerType: 'run_continuation', ownerId: randomUUID() },
      ];
      await db('media_references').insert(otherOwners.map(owner => ({
        ...owner, contentPath: '$', contentPathHash: 'e'.repeat(64),
      })));
      await db('runs').where({ id: runId }).update({ status: 'failed' });

      assert.deepEqual(await repository.releaseTransientMedia(runId, userId, [source]), []);
      assert.deepEqual(await pinned(), []);
      assert.equal((await repository.get(runId))?.workingContext, undefined);
      for (const owner of otherOwners) {
        assert.ok(await db('media_references').where(owner).first());
        assert.equal((await db('media').where({ id: owner.mediaId }).first()).status, 'ready');
      }
    });

    it('guards active and foreign Runs and leaves unrelated continuation state intact', async () => {
      const { runId, userId, repository, image, source, saveContext, pinned } = await createFrameRun();
      const copy = await image();
      const saved = await saveContext([copy]);
      await assert.rejects(repository.releaseTransientMedia(runId, userId, [source]), RunRecoveryRequiredError);
      await db('runs').where({ id: runId }).update({ status: 'queued' });
      await assert.rejects(repository.releaseTransientMedia(runId, userId, [source]), RunRecoveryRequiredError);
      await db('runs').where({ id: runId }).update({ status: 'cancelled' });
      await assert.rejects(repository.releaseTransientMedia(runId, 'other-owner', [source]), RunRecoveryRequiredError);
      assert.deepEqual(await repository.releaseTransientMedia(runId, userId, []), []);
      const listedSource = await image({ origin: 'tool_output', listedAt: new Date() });
      const upload = await image({ path: `users/${userId}/uploads` });
      assert.deepEqual(await repository.releaseTransientMedia(runId, userId, [listedSource, upload]), []);
      assert.deepEqual(await repository.get(runId), saved);
      assert.deepEqual(await pinned(), [copy]);
      assert.equal((await db('media').where({ id: copy }).first()).status, 'ready');

      assert.deepEqual(await repository.releaseTransientMedia(runId, userId, [source]), [copy]);
      assert.deepEqual(await pinned(), []);
    });

    it('refuses destructive rollback and restores the old constraint after explicit reference removal', async () => {
      await up(db);
      await insertReference('run_continuation');
      await insertReference('voice_recording');
      await insertReference('image_edit');
      const retained = await db('media_references').select('*');

      await assert.rejects(down(db), /retained references exist/);
      assert.deepEqual(await db('media_references').select('*'), retained);
      await db('media_references').where({ ownerType: 'run_continuation' }).del();
      const previous = await db('media_references').select('*');
      await down(db);
      assert.deepEqual(await db('media_references').select('*'), previous);
      await assert.rejects(insertReference('run_continuation'));
      await up(db);
      await insertReference('run_continuation');
    });
  });
}
