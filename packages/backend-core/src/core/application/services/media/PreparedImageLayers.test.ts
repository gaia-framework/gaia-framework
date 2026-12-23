import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sinon from 'sinon';
import type { Media } from '../../../domain/models/media/Media.js';
import { defaultImageEditLimits } from '../../../domain/models/images/ImageEditing.js';
import { KnexImageEditOperationRepository } from '../../../infrastructure/persistence/repositories/media/KnexImageEditOperationRepository.js';
import { MediaRepositoryImpl } from '../../../infrastructure/persistence/repositories/media/MediaRepositoryImpl.js';
import { ImageEditInputServiceImpl } from '../../../infrastructure/services/media/ImageEditInputServiceImpl.js';
import { ObjectStorageServiceAdapter } from '../../../infrastructure/services/storage/ObjectStorageServiceAdapter.js';
import { ImageEditingAppServiceImpl } from './ImageEditingAppServiceImpl.js';
import { ImageSourceGenerationService } from './ImageSourceGenerationService.js';
import { MediaUploadServiceImpl } from './MediaUploadServiceImpl.js';
import { PreparedImageLayers } from './PreparedImageLayers.js';

describe('prepared layer ownership and replay', () => {
  const sandbox = sinon.createSandbox();
  const signal = new AbortController().signal;
  const scope = { runId: 'run', conversationId: 'chat', messageIds: ['message'] };
  const options = { model: 'design', prompt: 'Keep the boat together' };
  const svg = '<svg>harbor</svg>';
  afterEach(() => sandbox.restore());

  function fixture() {
    const source: Media = {
      id: 'poster', userId: 'owner', type: 'image', mimeType: 'image/png', fileName: 'poster.png',
      bucket: 'private', key: 'poster', contentHash: 'hash', fileSize: 3, status: 'ready',
      origin: 'uploaded', referenceState: 'independent', uploadLeaseToken: null, uploadLeaseExpiresAt: null,
      uploadAttempts: 1, lastUploadError: null, createdAt: new Date(), updatedAt: new Date(),
    };
    const file: Media = {
      ...source, type: 'file', id: 'layers', key: 'layers', fileSize: Buffer.byteLength(svg),
      contentHash: createHash('sha256').update(svg).digest('hex'),
      metadata: { kind: 'image_layer_document', sourceMediaId: 'poster', sourceContentHash: source.contentHash },
    };
    const sources = sandbox.createStubInstance(ImageSourceGenerationService);
    sources.prepareLayerDocument.resolves({ svg, hasEditableText: false });
    const inputs = sandbox.createStubInstance(ImageEditInputServiceImpl);
    inputs.authorize.resolves([source]);
    const editing = sandbox.createStubInstance(ImageEditingAppServiceImpl);
    editing.getCapabilities.returns({ enabled: true, limits: defaultImageEditLimits, defaultModel: 'design', models: [] });
    const operations = sandbox.createStubInstance(KnexImageEditOperationRepository);
    operations.claim.callsFake(async operation => ({ claimed: true, operation: { ...operation, status: 'processing' } }));
    operations.complete.resolves(true);
    const uploads = sandbox.createStubInstance(MediaUploadServiceImpl);
    uploads.store.resolves(file);
    const media = sandbox.createStubInstance(MediaRepositoryImpl);
    media.findByIdForUser.resolves(file);
    const storage = sandbox.createStubInstance(ObjectStorageServiceAdapter);
    storage.getObject.resolves(Buffer.from(svg));
    const service = new PreparedImageLayers(sources, inputs, editing, operations, uploads, media, storage);
    return { service, sources, inputs, media, storage, operations, uploads, file };
  }

  it('reports the returned text capability, keeps the original private and replays without a second paid request', async () => {
    const { service, sources, inputs, media, operations, uploads } = fixture();
    const prepare = () => service.prepare('owner', 'poster', options, scope, 'call', async () => {}, signal);
    const result = await prepare();
    sinon.assert.calledWithExactly(inputs.authorize, 'owner', ['poster'], scope);
    assert.equal(result.layerDocumentId, 'layers');
    assert.equal(result.hasEditableText, false);
    assert.equal(result.images[0].mediaId, 'poster');
    assert.equal(uploads.store.firstCall.args[0].listedAt, null);
    assert.ok(!JSON.stringify(result).includes(svg));

    operations.claim.callsFake(async operation => ({ claimed: false, operation: { ...operation, status: 'completed', result } }));
    assert.deepEqual(await prepare(), result);
    sinon.assert.calledWithExactly(media.findByIdForUser, 'layers', 'owner');
    sinon.assert.calledOnce(sources.prepareLayerDocument);
    sinon.assert.calledOnce(uploads.store);
  });

  it('never regenerates or reads content for mismatched, missing or modified documents', async () => {
    const { service, sources, media, storage, file } = fixture();
    const open = () => service.open('owner', 'poster', 'layers', signal);
    await assert.rejects(service.open('owner', 'different', 'layers', signal), { code: 'layers_unavailable' });
    media.findByIdForUser.resolves(null);
    await assert.rejects(open(), { code: 'layers_unavailable' });
    sinon.assert.notCalled(storage.getObject);

    media.findByIdForUser.resolves(file);
    storage.getObject.resolves(Buffer.from('corrupt'));
    await assert.rejects(open(), { code: 'layers_unavailable' });
    sinon.assert.notCalled(sources.prepareLayerDocument);
  });
});
