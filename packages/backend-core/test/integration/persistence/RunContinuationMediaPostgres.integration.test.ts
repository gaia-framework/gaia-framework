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

    it('preserves existing references and saves published media with the fenced continuation', async () => {
      const previous = await db('media_references').select('*');
      await assert.rejects(insertReference('run_continuation'));
      await up(db);
      assert.deepEqual(await db('media_references').select('*'), previous);
      const runId = randomUUID();
      const authority = { runId, ownerId: 'fixture-worker' };
      await db.schema.createTable('runs', table => {
        table.uuid('id').primary();
        table.string('status');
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
      await db('runs').insert({ id: runId, status: 'running' });
      await db('run_processing_leases').insert({ ...authority, expiresAt: new Date(Date.now() + 60_000) });
      const repository = new KnexRunContinuationRepository(db, new KnexMediaReferenceRecorder());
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
