import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sinon from 'sinon';
import sharp from 'sharp';
import createKnex, { type Knex } from 'knex';
import { ImageEditInputServiceImpl } from './ImageEditInputServiceImpl.js';
import { MediaRepositoryImpl } from '../../persistence/repositories/media/MediaRepositoryImpl.js';
import { ObjectStorageServiceAdapter } from '../storage/ObjectStorageServiceAdapter.js';
import { defaultImageEditLimits } from '../../../domain/models/images/ImageEditing.js';
import type { Media } from '../../../domain/models/media/Media.js';

describe('Image edit source authorization and decoding', () => {
  const sandbox = sinon.createSandbox();
  let db: Knex;
  beforeEach(async () => {
    db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.schema.createTable('runs', table => { table.string('id'); table.string('userId'); table.string('conversationId'); });
    await db.schema.createTable('messages', table => { table.string('id'); table.string('conversationId'); table.json('content'); });
    await db.schema.createTable('tool_invocations', table => { table.string('runId'); table.string('conversationId'); table.string('status'); table.json('displayResult'); });
  });
  afterEach(async () => { sandbox.restore(); await db.destroy(); });
  async function fixture() {
    const data = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer();
    const record: Media = { id: 'source', userId: 'owner', type: 'image', mimeType: 'image/png', fileName: 'fixture.png', bucket: 'private', key: 'source',
      contentHash: createHash('sha256').update(data).digest('hex'), fileSize: data.length, origin: 'uploaded', status: 'ready', referenceState: 'independent',
      uploadLeaseToken: null, uploadLeaseExpiresAt: null, uploadAttempts: 1, lastUploadError: null, createdAt: new Date(), updatedAt: new Date() };
    const media = sandbox.createStubInstance(MediaRepositoryImpl); media.findByIdsForUser.resolves([record]);
    const storage = sandbox.createStubInstance(ObjectStorageServiceAdapter); storage.getObject.resolves(data);
    return { data, record, media, storage, service: new ImageEditInputServiceImpl(media, storage, db) };
  }
  it('requires ownership plus a retained Run message or completed same-Run result', async () => {
    const f = await fixture(); const scope = { runId: 'run', conversationId: 'convo', messageIds: ['retained'] };
    await assert.rejects(f.service.authorize('owner', ['source'], scope), { code: 'image_edit_source_unavailable' });
    await db('runs').insert({ id: 'run', userId: 'owner', conversationId: 'convo' });
    await db('messages').insert({ id: 'trimmed', conversationId: 'convo', content: JSON.stringify([{ type: 'image', mediaId: 'source' }]) });
    await assert.rejects(f.service.authorize('owner', ['source'], scope), { code: 'image_edit_source_unavailable' });
    await db('messages').insert({ id: 'retained', conversationId: 'convo', content: JSON.stringify([{ type: 'image', mediaId: 'source' }]) });
    assert.equal((await f.service.authorize('owner', ['source'], scope))[0].id, 'source');
    f.media.findByIdsForUser.resolves([]);
    await assert.rejects(f.service.authorize('another-owner', ['source'], scope), { code: 'image_edit_source_unavailable' });
  });
  for (const source of ['message', 'tool result']) {
    it(`treats malformed stored ${source} content as unavailable without discarding other valid references`, async () => {
      const f = await fixture(); const scope = { runId: 'run', conversationId: 'convo', messageIds: ['retained', 'valid'] };
      await db('runs').insert({ id: 'run', userId: 'owner', conversationId: 'convo' });
      if (source === 'message') {
        await db('messages').insert({ id: 'retained', conversationId: 'convo', content: 'legacy non-JSON content' });
      } else {
        await db('tool_invocations').insert({ runId: 'run', conversationId: 'convo', status: 'completed', displayResult: '{"partial":' });
      }
      await assert.rejects(f.service.authorize('owner', ['source'], scope), { code: 'image_edit_source_unavailable', statusCode: 404 });
      sinon.assert.notCalled(f.storage.getObject);
      await db('messages').insert({ id: 'valid', conversationId: 'convo', content: JSON.stringify([{ type: 'image', mediaId: 'source' }]) });
      assert.equal((await f.service.authorize('owner', ['source'], scope))[0].id, 'source');
    });
  }
  it('reads bounded storage bytes and validates actual format, hash, pixel count and decoded content', async () => {
    const f = await fixture(); const signal = new AbortController().signal;
    assert.deepEqual((await f.service.read([f.record], defaultImageEditLimits, signal))[0].data, f.data);
    sinon.assert.calledOnceWithMatch(f.storage.getObject, { key: 'source' }, { maxBytes: 10 * 1024 * 1024, abortSignal: signal });
    await assert.rejects(f.service.read([{ ...f.record, mimeType: 'image/jpeg' }], defaultImageEditLimits, signal), { code: 'image_edit_invalid_image' });
    await assert.rejects(f.service.read([{ ...f.record, contentHash: 'wrong' }], defaultImageEditLimits, signal), { code: 'image_edit_source_unavailable' });
    await assert.rejects(f.service.read([{ ...f.record, fileSize: 50_000_000 }], defaultImageEditLimits, signal), { code: 'image_edit_input_limit' });
    await assert.rejects(f.service.read([f.record], { ...defaultImageEditLimits, maxInputPixels: 4 }, signal), { code: 'image_edit_invalid_image' });
    await assert.rejects(f.service.read([f.record], defaultImageEditLimits, AbortSignal.abort()));
  });
});
