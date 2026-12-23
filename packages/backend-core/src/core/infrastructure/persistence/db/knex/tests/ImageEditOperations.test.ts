import { expect } from 'chai';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import { up as users } from '../../../../../../modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as media } from '../migrations/media/20250623010922_create_media_table.js';
import { up as references } from '../migrations/media/20260809000100_create_media_references_table.js';
import { up, down } from '../migrations/media/20260907000100_add_image_edit_operations.js';
import { KnexImageEditOperationRepository } from '../../../repositories/media/KnexImageEditOperationRepository.js';
import { KnexMediaReferenceRecorder } from '../../../repositories/media/KnexMediaReferenceRecorder.js';

describe('Durable image edit operations', function () {
  this.timeout(30_000);
  let db: Knex;
  let admin: Knex | undefined;
  let schema: string;
  let repository: KnexImageEditOperationRepository;
  const source = '11111111-1111-4111-8111-111111111111';
  const output = '22222222-2222-4222-8222-222222222222';
  const input = () => ({ id: 'operation', userId: 'owner', fingerprint: 'a'.repeat(64), sourceIds: [source], expiresAt: Date.now() + 60_000 });
  beforeEach(async () => {
    if (process.env.GAIA_IMAGE_EDIT_POSTGRES === 'true') {
      const connection = { host: process.env.POSTGRES_DATABASE_HOST ?? process.env.POSTGRES_DATABASE_URL ?? 'localhost',
        port: Number(process.env.POSTGRES_PORT ?? 5432), database: process.env.POSTGRES_DATABASE_NAME ?? 'gaia',
        user: process.env.POSTGRES_USER, password: process.env.POSTGRES_PASSWORD,
        ssl: process.env.POSTGRES_DATABASE_SSL_ENABLED === 'true' ? { rejectUnauthorized: process.env.POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false' } : undefined };
      admin = createKnex({ client: 'pg', connection, pool: { min: 0, max: 2 } });
      schema = `image_edit_test_${randomUUID().replaceAll('-', '')}`;
      await admin.raw('CREATE SCHEMA ??', [schema]);
      db = createKnex({ client: 'pg', connection, searchPath: [schema], pool: { min: 0, max: 2 } });
    } else {
      db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
      await db.raw('PRAGMA foreign_keys = ON');
    }
    await users(db); await media(db); await references(db); await up(db);
    await db('users').insert({ id: 'owner' });
    await db('media').insert([source, output].map(id => ({ id, userId: 'owner', type: 'image', mimeType: 'image/png',
      fileName: 'fixture.png', bucket: 'private', key: id, contentHash: 'a'.repeat(64), fileSize: 123,
      origin: 'generated', status: 'ready', referenceState: 'pending_reference' })));
    repository = new KnexImageEditOperationRepository(db, new KnexMediaReferenceRecorder());
  });
  afterEach(async () => {
    await db?.destroy();
    if (admin) { assert(/^image_edit_test_[a-f0-9]{32}$/.test(schema)); await admin.raw('DROP SCHEMA ?? CASCADE', [schema]); await admin.destroy(); admin = undefined; }
  });
  it('retains the prepared document with the message without republishing its source', async () => {
    const result = {
      operationId: 'operation', model: 'ideogram/ideogram-4-6', layerDocumentId: output,
      images: [{ type: 'image' as const, mediaId: source }],
    };
    await db('media').where({ id: source }).update({ listedAt: null });
    await repository.claim(input());
    expect(await repository.complete('operation', 'owner', result)).to.equal(true);
    expect((await db('media').where({ id: source }).first()).listedAt).to.be.null;
    expect(await db('media_references').where({ ownerType: 'image_edit' })).to.have.length(0);

    const recorder = new KnexMediaReferenceRecorder();
    await db.transaction(trx => recorder.addReferences(trx, 'message', 'reply', [{ value: result }]));
    const pins = await db('media_references').where({ ownerType: 'message' }).pluck('mediaId');
    expect(pins).to.have.members([source, output]);
  });

  it('claims once, pins inputs, atomically publishes outputs and reuses the completed result', async () => {
    expect(await repository.find('operation', 'owner')).to.be.undefined;
    expect((await repository.claim(input())).claimed).to.equal(true);
    expect((await repository.find('operation', 'owner'))?.status).to.equal('processing');
    expect(await repository.find('operation', 'another-owner')).to.be.undefined;
    expect((await repository.claim(input())).claimed).to.equal(false);
    expect(await db('media_references').where({ ownerType: 'image_edit' })).to.have.length(1);
    const result = { operationId: 'operation', model: 'openai/gpt-image-2', images: [{ type: 'image' as const, mediaId: output }] };
    expect(await repository.complete('operation', 'owner', result)).to.equal(true);
    expect((await repository.claim(input())).operation.result).to.deep.equal(result);
    expect((await repository.find('operation', 'owner'))?.result).to.deep.equal(result);
    expect(await db('media_references').where({ ownerType: 'image_edit' })).to.have.length(0);
    expect((await db('media').where({ id: output }).first()).referenceState).to.equal('independent');
    expect((await db('media').where({ id: output }).first()).listedAt).not.to.be.null;
    expect(await repository.complete('operation', 'owner', result)).to.equal(false);
  });
  it('fails closed on an identity collision and never exposes another owner operation', async () => {
    await repository.claim(input());
    await assert.rejects(repository.claim({ ...input(), userId: 'another-owner' }));
    expect((await db('image_edit_operations').first()).status).to.equal('processing');
  });
  it('rolls back publication if any output is missing', async () => {
    await repository.claim(input());
    const result = { operationId: 'operation', model: 'openai/gpt-image-2', images: [
      { type: 'image' as const, mediaId: output }, { type: 'image' as const, mediaId: '33333333-3333-4333-8333-333333333333' },
    ] };
    await assert.rejects(repository.complete('operation', 'owner', result));
    expect((await db('image_edit_operations').first()).status).to.equal('processing');
    expect((await db('media').where({ id: output }).first()).referenceState).to.equal('pending_reference');
    expect(await db('media_references').where({ ownerType: 'image_edit' })).to.have.length(1);
  });
  it('releases crashed-operation pins without regenerating or publishing outputs', async () => {
    await repository.claim({ ...input(), expiresAt: Date.now() - 1 });
    await repository.recoverExpired();
    expect((await repository.claim(input())).operation.status).to.equal('unknown');
    expect(await db('media_references').where({ ownerType: 'image_edit' })).to.have.length(0);
  });
  it('releases failed operation pins and can roll the migration back without disturbing other owners', async () => {
    await db.transaction(trx => new KnexMediaReferenceRecorder().addReferences(trx, 'message', 'original', [{ type: 'image', mediaId: source }]));
    await repository.claim(input()); await repository.fail('operation', 'owner', 'unknown');
    await down(db);
    expect(await db.schema.hasTable('image_edit_operations')).to.equal(false);
    expect(await db('media_references').where({ ownerType: 'message' })).to.have.length(1);
    expect(await db('media')).to.have.length(2);
  });
});
