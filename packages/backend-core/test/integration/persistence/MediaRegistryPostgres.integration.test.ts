import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { up as createMedia, down as dropMedia } from '../../../src/core/infrastructure/persistence/db/knex/migrations/media/20250623010922_create_media_table.js';
import { up as createMediaReferences, down as dropMediaReferences } from '../../../src/core/infrastructure/persistence/db/knex/migrations/media/20260809000100_create_media_references_table.js';
import { up as createUsers, down as dropUsers } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { KnexMediaReferenceRecorder } from '../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { KnexRunEventDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexRunEventDao.js';
import { KnexMessageDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexMessageDao.js';
import { up as createMessages } from '../../../src/core/infrastructure/persistence/db/knex/migrations/messages/20250623010752_create_messages_table.js';
import { KnexMediaDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexMediaDao.js';
import { MediaInUseError } from '../../../src/core/domain/ports/repositories/media/MediaRepository.js';
import type { Media } from '../../../src/core/domain/models/media/Media.js';

const describePostgres = process.env.GAIA_RUN_POSTGRES_MEDIA_TESTS === 'true'
  ? describe
  : describe.skip;

describePostgres('media registry PostgreSQL schema', function () {
  this.timeout(30_000);
  let admin: Knex;
  let database: Knex;
  let schemaName: string;

  beforeEach(async () => {
    schemaName = `media_test_${randomUUID().replaceAll('-', '')}`;
    admin = createPostgresClient();
    await admin.raw('CREATE SCHEMA ??', [schemaName]);
    database = createPostgresClient(schemaName);
    await createUsers(database);
    await createMedia(database);
    await createMediaReferences(database);
  });

  afterEach(async () => {
    await database?.destroy();
    if (admin && schemaName) await admin.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schemaName]);
    await admin?.destroy();
  });

  it('atomically appends reference-free Run events and keeps media attachments transactional', async () => {
    await database.schema.createTable('run_events', table => {
      table.uuid('id').primary();
      table.uuid('runId').notNullable();
      table.integer('sequence').notNullable();
      table.string('type').notNullable();
      table.jsonb('payload').notNullable();
      table.timestamp('createdAt').notNullable();
      table.unique(['runId', 'sequence']);
    });
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const dao = new KnexRunEventDao(logger, database, new KnexMediaReferenceRecorder());
    const runId = randomUUID();
    const event = { id: randomUUID(), runId, sequence: 1, type: 'run.created', payload: {}, createdAt: new Date() };
    const statements: string[] = [];
    const capture = (query: { sql: string }) => statements.push(query.sql);
    database.on('query', capture);
    await dao.append(event);
    database.off('query', capture);
    expect(statements).to.have.length(1);
    expect(await dao.list(runId)).to.have.length(1);

    const duplicates = await Promise.allSettled(Array.from({ length: 4 }, () =>
      dao.append({ ...event, id: randomUUID(), sequence: 2 })));
    expect(duplicates.filter(result => result.status === 'fulfilled')).to.have.length(1);
    expect(await dao.list(runId)).to.have.length(2);

    await database('users').insert({ id: 'user-1' });
    const mediaId = randomUUID();
    await database('media').insert({
      id: mediaId, userId: 'user-1', type: 'image', mimeType: 'image/png', fileName: 'image.png',
      bucket: 'private', key: mediaId, contentHash: 'a'.repeat(64), fileSize: 4,
      origin: 'tool_output', status: 'deletion_pending', referenceState: 'pending_reference',
    });
    const mediaEvent = { ...event, id: randomUUID(), sequence: 3, payload: { content: [{ type: 'image', mediaId }] } };
    let failure: unknown;
    try { await dao.append(mediaEvent); } catch (error) { failure = error; }
    expect(failure).to.be.instanceOf(Error);
    expect(await dao.list(runId)).to.have.length(2);
    expect(await database('media_references')).to.have.length(0);
    await database('media').where({ id: mediaId }).update({ status: 'ready' });
    await dao.append(mediaEvent);
    expect(await database('media_references').where({ ownerId: mediaEvent.id })).to.have.length(1);
    expect((await database('media').where({ id: mediaId }).first()).referenceState).to.equal('referenced');
  });

  it('commits message media references together and rolls back failed message persistence', async () => {
    await createMessages(database);
    await database('users').insert({ id: 'user-1' });
    const mediaId = randomUUID();
    await database('media').insert({
      id: mediaId, userId: 'user-1', type: 'image', mimeType: 'image/png', fileName: 'image.png',
      bucket: 'private', key: mediaId, contentHash: 'a'.repeat(64), fileSize: 4,
      origin: 'tool_output', status: 'ready', referenceState: 'pending_reference',
    });
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    let failRecall = true;
    const dao = new KnexMessageDao(logger, database, {
      markDirty: async () => { if (failRecall) throw new Error('recall unavailable'); },
    }, new KnexMediaReferenceRecorder());
    const message = {
      id: randomUUID(), role: 'assistant' as const, conversationId: 'conversation-1',
      content: [{ type: 'image' as const, mediaId }],
    };
    let failure: unknown;
    try {
      await dao.save(message);
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error);
    expect(await database('messages')).to.have.length(0);
    expect(await database('media_references')).to.have.length(0);
    expect((await database('media').first()).referenceState).to.equal('pending_reference');

    failRecall = false;
    await dao.save(message);
    expect(await database('media_references').where({ ownerId: message.id })).to.have.length(1);
    expect((await database('media').first()).referenceState).to.equal('referenced');
    await dao.updateContent(message.id, [{ type: 'text', text: 'Removed image' }]);
    expect(await database('media_references')).to.have.length(0);
  });

  it('enforces canonical ownership, references, indexes, and rollback', async () => {
    const mediaId = '11111111-1111-4111-8111-111111111111';
    await database('users').insert({ id: 'user-1' });
    await database('media').insert({
      id: mediaId,
      userId: 'user-1',
      type: 'image',
      mimeType: 'image/png',
      fileName: 'image.png',
      bucket: 'private',
      key: 'users/user-1/image.png',
      contentHash: 'a'.repeat(64),
      fileSize: 4,
      origin: 'uploaded',
      status: 'ready',
    });
    await database('media_references').insert({
      mediaId,
      ownerType: 'message',
      ownerId: 'message-1',
      contentPath: '$[0]',
      contentPathHash: 'b'.repeat(64),
    });

    const longPath = `$.${Array.from({ length: 80 }, (_, index) => `segment_${index}_${'x'.repeat(64)}`).join('.')}`;
    expect(longPath.length).to.be.greaterThan(255);
    await database('media_references').insert({
      mediaId,
      ownerType: 'tool_invocation',
      ownerId: 'tool-1',
      contentPath: longPath,
      contentPathHash: 'c'.repeat(64),
    });
    expect((await database('media_references').where({ ownerId: 'tool-1' }).first()).contentPath)
      .to.equal(longPath);

    const pendingMediaId = '22222222-2222-4222-8222-222222222222';
    await database('media').insert({
      id: pendingMediaId,
      userId: 'user-1',
      type: 'image',
      mimeType: 'image/png',
      fileName: 'pending.png',
      bucket: 'private',
      key: 'users/user-1/pending.png',
      contentHash: 'd'.repeat(64),
      fileSize: 4,
      origin: 'conversation_attachment',
      status: 'ready',
      referenceState: 'pending_reference',
    });
    const recorder = new KnexMediaReferenceRecorder();
    await database.transaction(transaction => recorder.addReferences(
      transaction,
      'message',
      'message-2',
      [{ type: 'image', mediaId: pendingMediaId }],
    ));
    expect((await database('media').where({ id: pendingMediaId }).first()).referenceState)
      .to.equal('referenced');
    const dao = new KnexMediaDao(database);
    let deletionFailure: unknown;
    try {
      await dao.claimMediaDeletion(pendingMediaId, 'user-1');
    } catch (error) {
      deletionFailure = error;
    }
    expect(deletionFailure).to.be.instanceOf(MediaInUseError);

    const indexes = await database.raw(`
      select indexname from pg_indexes
      where schemaname = current_schema()
    `);
    const indexNames = indexes.rows.map((row: { indexname: string }) => row.indexname);
    expect(indexNames).to.include.members([
      'media_bucket_key_unique',
      'idx_media_user_library_created',
      'idx_media_reference_state_updated',
      'media_references_identity_unique',
      'idx_media_references_owner',
    ]);

    await database('users').where({ id: 'user-1' }).del();
    expect(await database('media')).to.be.empty;
    expect(await database('media_references')).to.be.empty;

    await dropMediaReferences(database);
    await dropMedia(database);
    await dropUsers(database);
    expect(await database.schema.hasTable('media_references')).to.equal(false);
    expect(await database.schema.hasTable('media')).to.equal(false);
  });

  it('serializes upload intent claims across separate PostgreSQL clients', async () => {
    await database('users').insert({ id: 'user-1' });
    const secondDatabase = createPostgresClient(schemaName);
    try {
      const firstDao = new KnexMediaDao(database);
      const secondDao = new KnexMediaDao(secondDatabase);
      const media = uploadIntent();
      const now = new Date();
      const [first, second] = await Promise.all([
        firstDao.createOrClaimMediaUpload({
          media,
          leaseToken: 'lease-1',
          now,
          leaseDurationMs: 60_000,
        }),
        secondDao.createOrClaimMediaUpload({
          media: { ...media, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
          leaseToken: 'lease-2',
          now,
          leaseDurationMs: 60_000,
        }),
      ]);

      expect([first.state, second.state].sort()).to.deep.equal(['busy', 'claimed']);
      expect(Number((await database('media').count({ count: '*' }).first())?.count)).to.equal(1);
      const winner = first.state === 'claimed' ? first : second;
      const loserDao = first.state === 'claimed' ? secondDao : firstDao;
      await database('media').where({ id: winner.media.id }).update({
        uploadLeaseExpiresAt: new Date(Date.now() - 1_000),
      });
      const reclaimed = await loserDao.createOrClaimMediaUpload({
        media: { ...media, id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
        leaseToken: 'reclaimed-lease',
        now: new Date(),
        leaseDurationMs: 60_000,
      });
      expect(reclaimed.state).to.equal('claimed');
      expect(reclaimed.media.uploadAttempts).to.equal(2);
    } finally {
      await secondDatabase.destroy();
    }
  });

  it('claims orphan media using quoted PostgreSQL reference columns', async () => {
    await database('users').insert({ id: 'user-1' });
    const mediaId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    await database('media').insert({
      id: mediaId,
      userId: 'user-1',
      type: 'image',
      mimeType: 'image/png',
      fileName: 'orphan.png',
      bucket: 'private',
      key: 'users/user-1/orphan.png',
      contentHash: 'e'.repeat(64),
      fileSize: 4,
      origin: 'tool_output',
      status: 'ready',
      referenceState: 'pending_reference',
      createdAt: new Date('2026-08-01T00:00:00.000Z'),
      updatedAt: new Date('2026-08-01T00:00:00.000Z'),
    });

    const claims = await new KnexMediaDao(database).claimOrphanMediaDeletions(
      new Date('2026-08-02T00:00:00.000Z'),
      10,
    );

    expect(claims.map(claim => claim.media.id)).to.deep.equal([mediaId]);
    expect(claims[0]?.media.status).to.equal('deletion_pending');
  });
});

function uploadIntent(): Media {
  const now = new Date();
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    userId: 'user-1',
    type: 'image',
    mimeType: 'image/png',
    fileName: 'upload.png',
    bucket: 'private',
    key: 'users/user-1/upload.png',
    contentHash: 'a'.repeat(64),
    fileSize: 5,
    origin: 'conversation_attachment',
    listedAt: now,
    status: 'upload_pending',
    referenceState: 'pending_reference',
    uploadLeaseToken: null,
    uploadLeaseExpiresAt: null,
    uploadAttempts: 0,
    lastUploadError: null,
    createdAt: now,
    updatedAt: now,
  };
}

function createPostgresClient(searchPath?: string): Knex {
  const connectionString = process.env.POSTGRES_INTEGRATION_DATABASE_URL;
  const ssl = process.env.POSTGRES_DATABASE_SSL_ENABLED === 'true'
    ? {
        rejectUnauthorized:
          process.env.POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false',
      }
    : undefined;
  return createKnex({
    client: 'pg',
    connection: connectionString
      ? { connectionString, ssl }
      : {
          host: process.env.POSTGRES_DATABASE_HOST
            ?? process.env.POSTGRES_DATABASE_URL
            ?? 'localhost',
          port: Number(process.env.POSTGRES_PORT ?? 5432),
          database: process.env.POSTGRES_DATABASE_NAME ?? 'gaia',
          user: process.env.POSTGRES_USER,
          password: process.env.POSTGRES_PASSWORD,
          ssl,
        },
    ...(searchPath ? { searchPath: [searchPath] } : {}),
    pool: { min: 0, max: 2 },
  });
}
