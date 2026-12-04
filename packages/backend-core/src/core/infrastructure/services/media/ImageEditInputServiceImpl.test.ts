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
  async function fixture(width = 8, height = 8) {
    const data = await sharp({ create: { width, height, channels: 3, background: 'red' } })
      .png({ compressionLevel: 1 }).toBuffer();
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

  it('normalizes an opaque RGB canvas mask to grayscale, preserving black, feathered and white pixels', async () => {
    const f = await fixture(3, 1);
    const bytes = await sharp(Buffer.from([0,0,0,255, 127,127,127,255, 255,255,255,255]),
      { raw: { width: 3, height: 1, channels: 4 } }).png().toBuffer();
    const mask = await f.service.prepareMask(f.record, 'data:image/png;base64,' + bytes.toString('base64'),
      defaultImageEditLimits, new AbortController().signal);
    const info = await sharp(mask).metadata();
    assert.equal(info.channels, 1);
    assert.deepEqual(await sharp(mask).greyscale().raw().toBuffer(), Buffer.from([0, 127, 255]));
  });

  it('matches the displayed dimensions of an EXIF-rotated source', async () => {
    const f = await fixture();
    const source = await sharp({ create: { width: 3, height: 2, channels: 3, background: 'blue' } })
      .withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const record = { ...f.record, mimeType: 'image/jpeg', fileSize: source.length, contentHash: createHash('sha256').update(source).digest('hex') };
    f.storage.getObject.resolves(source);
    const makeMask = async (width: number, height: number) => 'data:image/png;base64,' +
      (await sharp({ create: { width, height, channels: 3, background: 'white' } }).png().toBuffer()).toString('base64');
    await f.service.prepareMask(record, await makeMask(2, 3), defaultImageEditLimits, new AbortController().signal);
    await assert.rejects(f.service.prepareMask(record, await makeMask(3, 2), defaultImageEditLimits, new AbortController().signal),
      { code: 'image_edit_invalid_mask' });
  });

  // An 8×8 two-frame APNG whose default frame is opaque white.
  const animated = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAABAAAAAQBPJcTWAAAACGFjVEz/////AAAAABOQ4IYAAAAaZmNUTAAAAAAAAAAIAAAACAAAAAAAAAAAAAEAAQAA/htVgwAAAA9JREFUeJxj+I8DMAwtCQC6Hr9BMJMK/AAAABpmY1RMAAAAAQAAAAEAAAABAAAAAAAAAAAAAQABAADNWTXlAAAAEGZkQVQAAAACeJxj+P//PwAF/gL+bdlpoAAAAABJRU5ErkJggg==';
  it('rejects animated PNG source images even when the decoder reports only the default frame', async () => {
    const f = await fixture();
    const data = Buffer.from(animated.slice('data:image/png;base64,'.length), 'base64');
    const source = { ...f.record, fileSize: data.length, contentHash: createHash('sha256').update(data).digest('hex') };
    f.storage.getObject.resolves(data);
    await assert.rejects(f.service.read([source], defaultImageEditLimits, new AbortController().signal), { code: 'image_edit_invalid_image' });
  });

  it('rejects empty, colored, transparent, malformed, over-budget and differently sized selections', async () => {
    const f = await fixture();
    const signal = new AbortController().signal;
    const png = async (color: string, width = 8) => 'data:image/png;base64,' +
      (await sharp({ create: { width, height: 8, channels: 4, background: color } }).png().toBuffer()).toString('base64');
    for (const bad of [animated, await png('red'), await png('black'), await png('rgba(255,255,255,0.5)'),
      await png('white', 7), 'data:image/png;base64,!!', 'data:image/png;base64,aGVsbG8=']) {
      await assert.rejects(f.service.prepareMask(f.record, bad, defaultImageEditLimits, signal), { code: 'image_edit_invalid_mask' });
    }
    const white = await png('white');
    await assert.rejects(f.service.prepareMask(f.record, white, { ...defaultImageEditLimits, maxInputBytes: 4 }, signal), { code: 'image_edit_invalid_mask' });
    await assert.rejects(f.service.prepareMask(f.record, white, { ...defaultImageEditLimits, maxTotalInputBytes: f.record.fileSize }, signal), { code: 'image_edit_invalid_mask' });
  });

  it('accepts a 4096-square PNG by default and respects a lower deployment pixel limit', async () => {
    const { data, record, service } = await fixture(4096, 4096);
    const signal = new AbortController().signal;
    const [source] = await service.read([record], defaultImageEditLimits, signal);
    assert.deepEqual(source.data, data);
    await assert.rejects(service.read([record], { ...defaultImageEditLimits, maxInputPixels: 16_000_000 }, signal),
      { code: 'image_edit_invalid_image' });
  });

  it('accepts a PNG at the exact 16,822,272-pixel ceiling', async () => {
    const { data, record, service } = await fixture(4736, 3552);
    const [source] = await service.read([record], defaultImageEditLimits, new AbortController().signal);
    assert.deepEqual(source.data, data);
  });

  it('rejects a PNG one row over the pixel ceiling even when its compressed bytes fit', async () => {
    const { record, service } = await fixture(4736, 3553);
    assert.ok(record.fileSize < defaultImageEditLimits.maxInputBytes);
    await assert.rejects(service.read([record], defaultImageEditLimits, new AbortController().signal),
      { code: 'image_edit_invalid_image' });
  });
});
