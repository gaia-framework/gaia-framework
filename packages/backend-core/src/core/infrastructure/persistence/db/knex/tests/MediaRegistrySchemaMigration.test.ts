import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { up as createUsers, down as dropUsers } from '../../../../../../modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as createMedia, down as dropMedia } from '../migrations/media/20250623010922_create_media_table.js';
import { up as createMediaReferences, down as dropMediaReferences } from '../migrations/media/20260809000100_create_media_references_table.js';
import { KnexMediaReferenceRecorder } from '../../../repositories/media/KnexMediaReferenceRecorder.js';

describe('media registry schema migrations', () => {
  let database: Knex;

  beforeEach(async () => {
    database = createKnex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await database.raw('PRAGMA foreign_keys = ON');
    await createUsers(database);
    await createMedia(database);
    await createMediaReferences(database);
  });

  afterEach(async () => database.destroy());

  it('creates the canonical registry and polymorphic owner references', async () => {
    expect(Object.keys(await database('media').columnInfo())).to.have.members([
      'id',
      'userId',
      'type',
      'mimeType',
      'fileName',
      'bucket',
      'key',
      'contentHash',
      'fileSize',
      'origin',
      'metadata',
      'duration',
      'resolution',
      'generationModel',
      'prompt',
      'listedAt',
      'status',
      'referenceState',
      'uploadLeaseToken',
      'uploadLeaseExpiresAt',
      'uploadAttempts',
      'lastUploadError',
      'createdAt',
      'updatedAt',
    ]);
    expect(Object.keys(await database('media_references').columnInfo())).to.have.members([
      'mediaId',
      'ownerType',
      'ownerId',
      'contentPath',
      'contentPathHash',
      'createdAt',
    ]);
    expect((await database('media').columnInfo()).key.type.toLowerCase()).to.include('text');

    const mediaIndexes = await database.raw("PRAGMA index_list('media')");
    expect(mediaIndexes.map((index: { name: string }) => index.name)).to.include.members([
      'media_bucket_key_unique',
      'idx_media_user_library_created',
      'idx_media_user_origin_created',
      'idx_media_user_content_hash',
      'idx_media_status_updated',
      'idx_media_reference_state_updated',
      'idx_media_upload_status_lease_updated',
    ]);
    const referenceIndexes = await database.raw("PRAGMA index_list('media_references')");
    expect(referenceIndexes.map((index: { name: string }) => index.name)).to.include.members([
      'media_references_identity_unique',
      'idx_media_references_media',
      'idx_media_references_owner',
    ]);
  });

  it('stores deterministic object keys longer than a bounded varchar', async () => {
    await database('users').insert({ id: 'user-1' });
    const longKey = [
      'users', 'u'.repeat(36),
      'conversations', 'c'.repeat(36),
      'runs', 'r'.repeat(36),
      'messages', 'm'.repeat(36),
      'trigger', `0-${'a'.repeat(64)}.png`,
    ].join('/');
    expect(longKey.length).to.be.greaterThan(255);

    await database('media').insert({
      id: '11111111-1111-4111-8111-111111111111',
      userId: 'user-1',
      type: 'image',
      mimeType: 'image/png',
      fileName: 'image.png',
      bucket: 'private',
      key: longKey,
      contentHash: 'a'.repeat(64),
      fileSize: 1,
      origin: 'conversation_attachment',
      status: 'ready',
    });

    expect((await database('media').where({ key: longKey }).first())?.key).to.equal(longKey);
  });

  it('enforces paired upload leases and nonnegative attempt counts', async () => {
    await database('users').insert({ id: 'user-1' });
    const base = {
      id: '11111111-1111-4111-8111-111111111111',
      userId: 'user-1',
      type: 'image',
      mimeType: 'image/png',
      fileName: 'pending.png',
      bucket: 'private',
      key: 'users/user-1/pending.png',
      contentHash: 'a'.repeat(64),
      fileSize: 1,
      origin: 'conversation_attachment',
    };

    await expect(database('media').insert({
      ...base,
      uploadLeaseToken: 'lease-without-expiry',
    })).to.be.rejected;
    await expect(database('media').insert({
      ...base,
      id: '22222222-2222-4222-8222-222222222222',
      key: 'users/user-1/negative.png',
      uploadAttempts: -1,
    })).to.be.rejected;
  });

  it('cascades user-owned media and its references', async () => {
    await database('users').insert({ id: 'user-1' });
    await database('media').insert({
      id: '11111111-1111-4111-8111-111111111111',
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
      mediaId: '11111111-1111-4111-8111-111111111111',
      ownerType: 'message',
      ownerId: 'message-1',
      contentPath: '$[0]',
      contentPathHash: 'b'.repeat(64),
    });

    await database('users').where({ id: 'user-1' }).del();

    expect(await database('media')).to.be.empty;
    expect(await database('media_references')).to.be.empty;
  });

  it('records deeply nested paths with bounded diagnostics and full-path hashes', async () => {
    const mediaId = '11111111-1111-4111-8111-111111111111';
    await database('users').insert({ id: 'user-1' });
    await database('media').insert({
      id: mediaId,
      userId: 'user-1',
      type: 'image',
      mimeType: 'image/png',
      fileName: 'deep.png',
      bucket: 'private',
      key: 'users/user-1/deep.png',
      contentHash: 'a'.repeat(64),
      fileSize: 4,
      origin: 'tool_output',
      status: 'ready',
      referenceState: 'pending_reference',
    });
    let value: unknown = { type: 'image', mediaId };
    for (let index = 0; index < 60; index += 1) {
      value = { [`segment_${index}_${'x'.repeat(110)}`]: value };
    }

    const recorder = new KnexMediaReferenceRecorder();
    await database.transaction(transaction => recorder.addReferences(
      transaction,
      'tool_invocation',
      'tool-1',
      value,
    ));

    const reference = await database('media_references').first();
    expect(reference.contentPath.length).to.be.at.most(2_048);
    expect(reference.contentPathHash).to.match(/^[a-f0-9]{64}$/);
    expect((await database('media').where({ id: mediaId }).first()).referenceState).to.equal('referenced');
  });

  it('rejects canonical references until the media upload is ready', async () => {
    const mediaId = '11111111-1111-4111-8111-111111111111';
    await database('users').insert({ id: 'user-1' });
    await database('media').insert({
      id: mediaId,
      userId: 'user-1',
      type: 'image',
      mimeType: 'image/png',
      fileName: 'pending-upload.png',
      bucket: 'private',
      key: 'users/user-1/pending-upload.png',
      contentHash: 'a'.repeat(64),
      fileSize: 4,
      origin: 'conversation_attachment',
      status: 'upload_pending',
      referenceState: 'pending_reference',
    });
    const recorder = new KnexMediaReferenceRecorder();

    let failure: unknown;
    try {
      await database.transaction(transaction => recorder.addReferences(
        transaction,
        'message',
        'message-1',
        [{ type: 'image', mediaId }],
      ));
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.equal('Canonical content references unavailable media');
    expect(await database('media_references')).to.be.empty;
    expect((await database('media').where({ id: mediaId }).first()).status)
      .to.equal('upload_pending');
  });

  it('keeps complete-path hashes distinct when bounded diagnostic segments collide', async () => {
    const mediaId = '11111111-1111-4111-8111-111111111111';
    await database('users').insert({ id: 'user-1' });
    await database('media').insert({
      id: mediaId,
      userId: 'user-1',
      type: 'image',
      mimeType: 'image/png',
      fileName: 'colliding-paths.png',
      bucket: 'private',
      key: 'users/user-1/colliding-paths.png',
      contentHash: 'a'.repeat(64),
      fileSize: 4,
      origin: 'tool_output',
      status: 'ready',
      referenceState: 'pending_reference',
    });
    const sharedPrefix = 'x'.repeat(130);
    const value = {
      [`${sharedPrefix}-first`]: { type: 'image', mediaId },
      [`${sharedPrefix}-second`]: { type: 'image', mediaId },
    };

    const recorder = new KnexMediaReferenceRecorder();
    await database.transaction(transaction => recorder.addReferences(
      transaction,
      'tool_invocation',
      'tool-1',
      value,
    ));

    const references = await database('media_references').where({ mediaId });
    expect(references).to.have.length(2);
    expect(new Set(references.map(reference => reference.contentPathHash)).size).to.equal(2);
  });

  it('starts the orphan grace clock when the final internal reference is removed', async () => {
    const mediaId = '11111111-1111-4111-8111-111111111111';
    await database('users').insert({ id: 'user-1' });
    await database('media').insert({
      id: mediaId,
      userId: 'user-1',
      type: 'image',
      mimeType: 'image/png',
      fileName: 'tool.png',
      bucket: 'private',
      key: 'users/user-1/tool.png',
      contentHash: 'a'.repeat(64),
      fileSize: 4,
      origin: 'tool_output',
      status: 'ready',
      referenceState: 'pending_reference',
      createdAt: new Date('2026-08-01T00:00:00.000Z'),
      updatedAt: new Date('2026-08-01T00:00:00.000Z'),
    });
    const recorder = new KnexMediaReferenceRecorder();
    await database.transaction(transaction => recorder.addReferences(
      transaction,
      'tool_invocation',
      'tool-1',
      [{ type: 'image', mediaId }],
    ));
    await database('media').where({ id: mediaId }).update({
      updatedAt: new Date('2026-08-01T00:00:00.000Z'),
    });

    await database.transaction(transaction => recorder.deleteReferences(
      transaction,
      'tool_invocation',
      'tool-1',
    ));

    expect(await database('media_references').where({ mediaId })).to.be.empty;
    const detached = await database('media').where({ id: mediaId }).first();
    expect(detached.referenceState).to.equal('referenced');
    expect(new Date(detached.updatedAt).getTime()).to.be.greaterThan(
      new Date('2026-08-01T00:00:00.000Z').getTime(),
    );
  });

  it('protects media referenced by connected-device event payload fields', async () => {
    const mediaId = '11111111-1111-4111-8111-111111111111';
    await database('users').insert({ id: 'user-1' });
    await database('media').insert({
      id: mediaId,
      userId: 'user-1',
      type: 'image',
      mimeType: 'image/png',
      fileName: 'device-capture.png',
      bucket: 'private',
      key: 'users/user-1/device-capture.png',
      contentHash: 'a'.repeat(64),
      fileSize: 4,
      origin: 'connected_device',
      status: 'ready',
      referenceState: 'independent',
      listedAt: new Date(),
    });
    const recorder = new KnexMediaReferenceRecorder();

    await database.transaction(transaction => recorder.addReferences(
      transaction,
      'connected_device_event',
      'device-event-1',
      { mediaId, nested: { mediaId: 'unrelated-application-value' } },
    ));

    const references = await database('media_references')
      .where({ ownerType: 'connected_device_event', ownerId: 'device-event-1' });
    expect(references).to.have.length(1);
    expect(references[0]).to.include({ mediaId, contentPath: '$.mediaId' });
  });

  it('records Workspace artifact outputs as canonical references', async () => {
    const mediaId = '11111111-1111-4111-8111-111111111111';
    await database('users').insert({ id: 'user-1' });
    await database('media').insert({
      id: mediaId,
      userId: 'user-1',
      type: 'file',
      mimeType: 'application/zip',
      fileName: 'project.zip',
      bucket: 'private',
      key: 'users/user-1/workspace-runs/workspace-1/artifacts/hash.zip',
      contentHash: 'a'.repeat(64),
      fileSize: 4,
      origin: 'workspace_artifact',
      status: 'ready',
      referenceState: 'pending_reference',
      listedAt: new Date(),
    });
    const recorder = new KnexMediaReferenceRecorder();

    await database.transaction(transaction => recorder.replaceReferences(
      transaction,
      'workspace_run',
      'workspace-1',
      { artifacts: [{ mediaId, path: 'artifacts/project.zip' }] },
    ));

    expect(await database('media_references').where({
      mediaId,
      ownerType: 'workspace_run',
      ownerId: 'workspace-1',
    }).first()).to.include({ contentPath: '$.artifacts[0].mediaId' });
    expect((await database('media').where({ id: mediaId }).first()).referenceState).to.equal('referenced');
  });

  it('rolls back in dependency order', async () => {
    await dropMediaReferences(database);
    await dropMedia(database);
    await dropUsers(database);

    expect(await database.schema.hasTable('media_references')).to.equal(false);
    expect(await database.schema.hasTable('media')).to.equal(false);
    expect(await database.schema.hasTable('users')).to.equal(false);
  });
});
