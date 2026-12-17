import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { ImageEditingAppServiceImpl } from './ImageEditingAppServiceImpl.js';
import { ImageEditInputServiceImpl } from '../../../infrastructure/services/media/ImageEditInputServiceImpl.js';
import { ImageEditingProviderFactoryImpl } from '../../../infrastructure/ai/images/editing/ImageEditingProviderFactoryImpl.js';
import { ImageEditingTool } from '../../../infrastructure/ai/tools/implementations/images/ImageEditingTool.js';
import { MetaImageEditingProvider, OpenAIImageEditingProvider } from '../../../infrastructure/ai/images/editing/OpenAICompatibleImageEditingProvider.js';
import { BlackForestLabsImageEditingProvider } from '../../../infrastructure/ai/images/blackforestlabs/BlackForestLabsImageEditingProvider.js';
import sharp from 'sharp';
import { KnexImageEditOperationRepository } from '../../../infrastructure/persistence/repositories/media/KnexImageEditOperationRepository.js';
import { MediaUploadServiceImpl } from './MediaUploadServiceImpl.js';
import { MediaAppServiceImpl } from './MediaAppServiceImpl.js';
import { MediaRepositoryImpl } from '../../../infrastructure/persistence/repositories/media/MediaRepositoryImpl.js';
import { WinstonLoggerService } from '../../../infrastructure/services/logging/WinstonLoggerService.js';
import type { Media } from '../../../domain/models/media/Media.js';

describe('Image editing application safety', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());
  const fixtureMedia = (id: string): Media => ({ id, userId: 'owner', type: 'image', mimeType: 'image/png', fileName: 'fixture.png',
    bucket: 'private', key: id, contentHash: 'a'.repeat(64), fileSize: 3, origin: 'generated', status: 'ready', referenceState: 'independent',
    uploadLeaseToken: null, uploadLeaseExpiresAt: null, uploadAttempts: 1, lastUploadError: null, createdAt: new Date(), updatedAt: new Date() });
  function fixture() {
    const config = sandbox.createStubInstance(ConfigService); config.getOptionalBoolean.returns(true);
    config.getOptionalString.withArgs('ai.images.editing.defaultModel').returns('openai/gpt-image-2');
    config.getOptionalString.withArgs('ai.llm.providers.openai.apiKey').returns('fixture-secret');
    const inputs = sandbox.createStubInstance(ImageEditInputServiceImpl);
    inputs.authorize.resolves([fixtureMedia('source')]); inputs.read.resolves([{ data: Buffer.from('png'), mimeType: 'image/png' }]);
    const providers = sandbox.createStubInstance(ImageEditingProviderFactoryImpl);
    const provider = sandbox.createStubInstance(OpenAIImageEditingProvider);
    provider.getModels.returns(new OpenAIImageEditingProvider(config).getModels());
    provider.editImages.resolves([{ data: Buffer.from('png'), mimeType: 'image/png' }]); providers.getProvider.returns(provider); providers.getModels.returns([]);
    const operations = sandbox.createStubInstance(KnexImageEditOperationRepository);
    operations.claim.callsFake(async value => ({ claimed: true, operation: { ...value, status: 'processing' } })); operations.complete.resolves(true); operations.fail.resolves();
    const uploads = sandbox.createStubInstance(MediaUploadServiceImpl); uploads.store.resolves(fixtureMedia('result'));
    const mediaApp = sandbox.createStubInstance(MediaAppServiceImpl); mediaApp.deleteMedia.resolves();
    const media = sandbox.createStubInstance(MediaRepositoryImpl); media.findByIdsForUser.resolves([fixtureMedia('result')]);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const service = new ImageEditingAppServiceImpl(config, providers, inputs, operations, uploads, mediaApp, media, logger);
    return { service, config, inputs, providers, provider, operations, uploads, mediaApp, media, logger };
  }
  const request = { inputMediaIds: ['source'], prompt: 'Make it blue' };

  it('exposes the intersection of editor and deployment limits to the library and edit_image', () => {
    const f = fixture();
    f.config.getOptionalString.withArgs('ai.images.providers.meta.apiKey').returns('test-key');
    f.providers.getModels.returns(new MetaImageEditingProvider(f.config).getModels());
    const tool = new ImageEditingTool(f.service, f.config);

    for (const [inputs, outputs] of [[4, 4], [10, 7], [3, 1]]) {
      f.config.getOptionalNumber.withArgs('ai.images.editing.maxInputImages').returns(inputs);
      f.config.getOptionalNumber.withArgs('ai.images.editing.maxOutputImages').returns(outputs);
      const [legacy, current] = f.service.getCapabilities().models;
      assert.equal(current.maxInputImages, inputs);
      assert.equal(current.maxOutputImages, outputs);
      assert.equal(legacy.maxInputImages, Math.min(inputs, 4));
      assert.equal(legacy.maxOutputImages, Math.min(outputs, 4));

      const { schema, approval } = tool.getFunctions()[0];
      assert.equal(approval?.mode, 'always');
      const fields = schema.parameters?.properties;
      assert.ok(fields);
      assert.equal(fields.inputMediaIds.maxItems, inputs);
      assert.equal(fields.numberOfImages.maximum, outputs);
      assert.match(fields.prompt.description ?? '', /@Image1/);
    }
  });

  const execution = { idempotencyKey: 'key', scope: { runId: 'run', conversationId: 'conversation', messageIds: ['message'] } };
  const selection = { model: 'openai/gpt-image-2', maskMediaId: 'mask', maskSourceMediaId: 'source' };
  const maskMedia = { ...fixtureMedia('mask'), metadata: { kind: 'image_edit_mask', sourceMediaId: 'source', sourceContentHash: 'a'.repeat(64) } };
  it('stores a private unlisted mask bound to the owned original, and validates that binding on Run admission', async () => {
    const f = fixture();
    f.providers.getModels.returns(f.provider.getModels());
    f.inputs.prepareMask.resolves(Buffer.from('canonical-mask'));
    f.uploads.store.resolves(maskMedia);
    f.media.findByIdForUser.withArgs('mask', 'owner').resolves(maskMedia);
    assert.deepEqual(await f.service.uploadMask('owner', 'source', 'data:image/png;base64,...', new AbortController().signal), { mediaId: 'mask' });
    sinon.assert.calledOnceWithMatch(f.uploads.store, { userId: 'owner', origin: 'tool_output', listedAt: null,
      referenceState: 'pending_reference', metadata: maskMedia.metadata, buffer: Buffer.from('canonical-mask') });
    await f.service.validateMaskSelection('owner', selection);
    await assert.rejects(f.service.validateMaskSelection('other', selection), { code: 'image_edit_invalid_mask' });
    await assert.rejects(f.service.validateMaskSelection('owner', { ...selection, model: 'unsupported' }), { code: 'image_edit_mask_unsupported' });
    sinon.assert.notCalled(f.provider.editImages);
  });
  it('includes the exact saved mask in the operation and replays only identical masked edits', async () => {
    const f = fixture();
    f.media.findByIdForUser.withArgs('mask', 'owner').resolves(maskMedia);
    f.media.findByIdForUser.withArgs('replacement', 'owner').resolves({ ...maskMedia, id: 'replacement', contentHash: 'b'.repeat(64) });
    const original = { data: Buffer.from('original'), mimeType: 'image/png' };
    const painted = { data: Buffer.from('painted'), mimeType: 'image/png' };
    f.inputs.read.resolves([original, painted]);
    const edit = { ...request, maskMediaId: selection.maskMediaId, model: selection.model };
    const result = await f.service.edit('owner', edit, execution);
    sinon.assert.calledOnceWithMatch(f.provider.editImages, { images: [original], mask: painted }, 'owner');
    const claim = f.operations.claim.firstCall.args[0];
    assert.deepEqual(claim.sourceIds, ['source', 'mask']);
    f.operations.find.resolves({ ...claim, status: 'completed', result });
    assert.deepEqual(await f.service.edit('owner', edit, execution), result);
    for (const changed of [request, { ...edit, maskMediaId: 'replacement' }]) {
      await assert.rejects(f.service.edit('owner', changed, execution), { code: 'image_edit_key_conflict' });
    }
    sinon.assert.calledOnce(f.provider.editImages);
  });
  it('replays a completed edit after mask cleanup while rechecking the owned source and saved outputs', async () => {
    const f = fixture();
    const edit = { ...request, maskMediaId: 'mask' };
    f.media.findByIdForUser.withArgs('mask', 'owner').onFirstCall().resolves(maskMedia);
    f.inputs.read.resolves([ { mimeType: 'image/png', data: Buffer.from('source') }, { mimeType: 'image/png', data: Buffer.from('mask') } ]);
    const result = await f.service.edit('owner', edit, execution);
    f.operations.find.withArgs(result.operationId, 'owner').resolves({
      ...f.operations.claim.firstCall.args[0], status: 'completed', result,
    });
    assert.deepEqual(await f.service.edit('owner', edit, execution), result);
    sinon.assert.calledOnce(f.media.findByIdForUser);
    await assert.rejects(f.service.edit('owner', { ...edit, maskMediaId: 'other-mask' }, execution),
      { code: 'image_edit_key_conflict' });
    await assert.rejects(f.service.edit('owner', edit, { ...execution, idempotencyKey: 'new-operation' }),
      { code: 'image_edit_invalid_mask' });
    f.media.findByIdsForUser.resolves([]);
    await assert.rejects(f.service.edit('owner', edit, execution), { code: 'image_edit_result_unavailable' });
    f.inputs.authorize.rejects(new Error('Source no longer available to this user'));
    await assert.rejects(f.service.edit('owner', edit, execution), /Source no longer available/);
    sinon.assert.calledOnce(f.operations.claim);
    sinon.assert.calledOnce(f.provider.editImages);
  });
  it('rejects unrelated, unbound, changed-source, and unsupported selections before an operation or provider call', async () => {
    const f = fixture();
    const edit = { ...request, ...selection };
    for (const bad of [{ ...edit, inputMediaIds: ['other', 'source'] }, { ...edit, maskMediaId: undefined },
      { ...edit, inputMediaIds: ['source', 'mask'] }]) {
      await assert.rejects(f.service.edit('owner', bad, execution), { code: 'image_edit_invalid_mask' });
    }
    for (const bad of [fixtureMedia('mask'), { ...maskMedia, status: 'deletion_pending' as const },
      { ...maskMedia, metadata: { ...maskMedia.metadata, sourceMediaId: 'other' } },
      { ...maskMedia, metadata: { ...maskMedia.metadata, sourceContentHash: 'stale' } }]) {
      f.media.findByIdForUser.resolves(bad);
      await assert.rejects(f.service.edit('owner', edit, execution), { code: 'image_edit_invalid_mask' });
    }
    await assert.rejects(f.service.edit('owner', { ...edit, outputFormat: 'gif' }, execution), { code: 'image_edit_mask_unsupported' });
    f.inputs.authorize.resolves([maskMedia]);
    await assert.rejects(f.service.edit('owner', request, execution), { code: 'image_edit_invalid_mask' });
    sinon.assert.notCalled(f.operations.claim);
    sinon.assert.notCalled(f.provider.editImages);
  });
  it('preserves FLUX reference order and replays a two-reference JPEG edit without a second submission', async () => {
    const f = fixture();
    const makeImage = (color: string) => sharp({ create: { width: 512, height: 512, channels: 3, background: color } });
    const primary = await makeImage('red').jpeg().toBuffer();
    const reference = await makeImage('blue').png().toBuffer();
    const edited = await makeImage('blue').jpeg().toBuffer();
    const network = sandbox.stub(globalThis, 'fetch');
    network.onFirstCall().resolves(Response.json({ polling_url: 'https://api.us2.bfl.ai/v1/get_result?id=fixture' }));
    network.onSecondCall().resolves(Response.json({ status: 'Ready', result: { sample: 'https://delivery.bfl.ai/fixture.jpg' } }));
    const download = sandbox.stub().resolves({ buffer: edited, mimeType: 'image/jpeg' });
    f.config.getOptionalString.withArgs('ai.images.providers.blackforestlabs.apiKey').returns('fixture-key');
    f.providers.getProvider.returns(new BlackForestLabsImageEditingProvider(f.config, { fetch: download }));
    f.inputs.authorize.callsFake(async (_user, ids) => ids.map(fixtureMedia));
    f.inputs.read.resolves([{ data: primary, mimeType: 'image/jpeg' }, { data: reference, mimeType: 'image/png' }]);
    const edit = { ...request, inputMediaIds: ['source', 'reference'], model: 'bfl/flux-3.1-image',
      size: '512x512' as const, outputFormat: 'jpeg' as const };
    const result = await f.service.edit('owner', edit, execution);
    const submitted = JSON.parse(String(network.firstCall.args[1]?.body));
    assert.deepEqual(submitted.images, [`data:image/jpeg;base64,${primary.toString('base64')}`, `data:image/png;base64,${reference.toString('base64')}`]);
    assert.equal(submitted.output_format, 'jpeg');
    sinon.assert.calledOnceWithMatch(f.uploads.store, { buffer: edited, mimeType: 'image/jpeg', displayFileName: 'edited-1.jpg' });
    f.operations.find.resolves({ ...f.operations.claim.firstCall.args[0], status: 'completed', result });
    assert.deepEqual(await f.service.edit('owner', edit, execution), result);
    await assert.rejects(f.service.edit('owner', { ...edit, inputMediaIds: ['reference', 'source'] }, execution), { code: 'image_edit_key_conflict' });
    sinon.assert.calledTwice(network); // One submission and one poll.
    sinon.assert.calledOnce(download);
    sinon.assert.calledOnce(f.uploads.store);
  });
  it('preserves old default fingerprints and rejects changed output controls before any repeated effects', async () => {
    const f = fixture();
    const result = await f.service.edit('owner', request, execution);
    const claimed = f.operations.claim.firstCall.args[0];
    f.operations.find.resolves({ ...claimed, status: 'completed', result });
    assert.deepEqual(await f.service.edit('owner', { ...request, quality: 'auto', background: 'auto', outputFormat: 'png' }, execution), result);
    for (const changed of [{ quality: 'high' as const }, { background: 'transparent' as const },
      { outputFormat: 'jpeg' as const }, { outputFormat: 'webp' as const, outputCompression: 75 },
      { model: 'openai/gpt-image-2.6-flare', outputFormat: 'gif' as const, frameCount: 8 },
      { model: 'openai/gpt-image-2.6-flare', outputFormat: 'gif' as const, frameDurationMs: 120 }]) {
      await assert.rejects(f.service.edit('owner', { ...request, ...changed }, execution), { code: 'image_edit_key_conflict' });
    }
    sinon.assert.calledOnce(f.provider.editImages);
  });
  it('replays identical GIF settings and conflicts on either animation control without another provider call', async () => {
    const f = fixture();
    f.provider.editImages.resolves([{ data: Buffer.from('gif'), mimeType: 'image/gif' }]);
    const animated = { ...request, model: 'openai/gpt-image-2.6-flare', outputFormat: 'gif' as const,
      frameCount: 8, frameDurationMs: 120 };
    const result = await f.service.edit('owner', animated, execution);
    const claimed = f.operations.claim.firstCall.args[0];
    f.operations.find.resolves({ ...claimed, status: 'completed', result });
    assert.deepEqual(await f.service.edit('owner', animated, execution), result);
    await assert.rejects(f.service.edit('owner', { ...animated, frameCount: 9 }, execution), { code: 'image_edit_key_conflict' });
    await assert.rejects(f.service.edit('owner', { ...animated, frameDurationMs: 140 }, execution), { code: 'image_edit_key_conflict' });
    sinon.assert.calledOnce(f.provider.editImages);
  });
  for (const [format, extension, model] of [
    ['jpeg', 'jpg', 'openai/gpt-image-2.5-sunburst'],
    ['webp', 'webp', 'openai/gpt-image-2.5-sunburst'],
    ['gif', 'gif', 'openai/gpt-image-2.6-sunburst'],
  ] as const) {
    it('persists ' + format + ' with matching content type and filename', async () => {
      const f = fixture();
      f.provider.editImages.resolves([{ data: Buffer.from('encoded-fixture'), mimeType: 'image/' + format }]);
      await f.service.edit('owner', { ...request, model, outputFormat: format }, execution);
      sinon.assert.calledOnceWithMatch(f.uploads.store, { mimeType: 'image/' + format, extension, displayFileName: 'edited-1.' + extension });
    });
  }
  it('uses Sunburst when no explicit editing default exists and rejects invalid controls before claiming an operation', async () => {
    const f = fixture(); f.config.getOptionalString.withArgs('ai.images.editing.defaultModel').returns(undefined);
    assert.equal(f.service.getCapabilities().defaultModel, 'openai/gpt-image-2.5-sunburst');
    await assert.rejects(f.service.edit('owner', { ...request, outputFormat: 'jpeg', background: 'transparent' }, execution), { code: 'image_edit_invalid_request' });
    sinon.assert.notCalled(f.operations.claim); sinon.assert.notCalled(f.provider.editImages);
  });
  it('uses trusted scope and configured default, publishes new media and never changes the source', async () => {
    const f = fixture(); const result = await f.service.edit('owner', request, execution);
    assert.equal(result.model, 'openai/gpt-image-2');
    sinon.assert.calledOnceWithExactly(f.inputs.authorize, 'owner', ['source'], execution.scope);
    sinon.assert.calledOnceWithMatch(f.provider.editImages, { numberOfImages: 1, size: 'auto', model: 'openai/gpt-image-2' });
    sinon.assert.calledOnceWithMatch(f.uploads.store, { userId: 'owner', origin: 'generated', referenceState: 'pending_reference', listedAt: null });
    sinon.assert.notCalled(f.mediaApp.deleteMedia);
  });
  it('reuses completed operations and rejects conflicting keys without executing an editor', async () => {
    const f = fixture(); const result = await f.service.edit('owner', request, execution);
    const claimed = f.operations.claim.firstCall.args[0];
    f.operations.claim.resolves({ claimed: false, operation: { ...claimed, status: 'completed', result } });
    assert.deepEqual(await f.service.edit('owner', request, execution), result);
    await assert.rejects(f.service.edit('owner', { ...request, prompt: 'Different' }, execution), { code: 'image_edit_key_conflict' });
    sinon.assert.calledOnce(f.provider.editImages);
    f.media.findByIdsForUser.resolves([]);
    await assert.rejects(f.service.edit('owner', request, execution), { code: 'image_edit_result_unavailable' });
    sinon.assert.calledOnce(f.provider.editImages);
  });
  it('rejects source authorization, invalid input and disabled editing before provider effects', async () => {
    const f = fixture(); f.inputs.authorize.rejects(new Error('Unavailable'));
    await assert.rejects(f.service.edit('owner', request, execution));
    await assert.rejects(f.service.edit('owner', { ...request, inputMediaIds: Array(5).fill('source') }, execution));
    f.config.getOptionalBoolean.returns(false);
    await assert.rejects(f.service.edit('owner', request, execution), { code: 'image_edit_disabled' });
    sinon.assert.notCalled(f.provider.editImages); sinon.assert.notCalled(f.operations.claim);
  });
  it('bounds active edits and cancellation without replaying or deleting the source', async () => {
    const f = fixture(); f.config.getOptionalNumber.withArgs('ai.images.editing.concurrency').returns(1);
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    f.provider.editImages.callsFake(async input => { entered(); await new Promise((_resolve, reject) => input.abortSignal.addEventListener('abort', () => reject(input.abortSignal.reason), { once: true })); return []; });
    const controller = new AbortController();
    const pending = f.service.edit('owner', request, { ...execution, abortSignal: controller.signal });
    await started;
    await assert.rejects(f.service.edit('owner', request, { ...execution, idempotencyKey: 'second' }), { code: 'image_edit_busy' });
    controller.abort(); await assert.rejects(pending, { code: 'image_edit_cancelled' });
    sinon.assert.calledOnce(f.provider.editImages); sinon.assert.calledOnce(f.operations.fail); sinon.assert.notCalled(f.mediaApp.deleteMedia);
  });
  it('cleans only unpublished request outputs and preserves uncertain commits for reconciliation', async () => {
    const f = fixture();
    f.provider.editImages.resolves([{ data: Buffer.from('png'), mimeType: 'image/png' }, { data: Buffer.from('png'), mimeType: 'image/png' }]);
    f.uploads.store.onSecondCall().rejects(new Error('Storage failed'));
    await assert.rejects(f.service.edit('owner', { ...request, numberOfImages: 2 }, execution));
    sinon.assert.calledOnceWithExactly(f.mediaApp.deleteMedia, 'result', 'owner');
    f.mediaApp.deleteMedia.resetHistory(); f.uploads.store.resetBehavior(); f.uploads.store.resolves(fixtureMedia('result'));
    f.provider.editImages.resolves([{ data: Buffer.from('png'), mimeType: 'image/png' }]);
    f.operations.complete.rejects(new Error('Uncertain transaction outcome'));
    await assert.rejects(f.service.edit('owner', request, { ...execution, idempotencyKey: 'other' }));
    sinon.assert.notCalled(f.mediaApp.deleteMedia);
  });
  it('replays completed edits and reports known conflicts while all editor slots are busy', async () => {
    const f = fixture(); f.config.getOptionalNumber.withArgs('ai.images.editing.concurrency').returns(1);
    const result = await f.service.edit('owner', request, execution);
    const claimed = f.operations.claim.firstCall.args[0];
    f.operations.find.withArgs(claimed.id, 'owner').resolves({ ...claimed, status: 'completed', result });
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    f.provider.editImages.callsFake(async () => { entered(); await released; return [{ data: Buffer.from('png'), mimeType: 'image/png' }]; });
    const active = f.service.edit('owner', request, { ...execution, idempotencyKey: 'other-active-edit' });
    try {
      await started;
      assert.deepEqual(await f.service.edit('owner', request, execution), result);
      await assert.rejects(f.service.edit('owner', { ...request, prompt: 'Conflicting prompt' }, execution), { code: 'image_edit_key_conflict' });
      for (const status of ['processing', 'unknown', 'failed'] as const) {
        f.operations.find.withArgs(claimed.id, 'owner').resolves({ ...claimed, status });
        await assert.rejects(f.service.edit('owner', request, execution), { code: 'image_edit_already_started' });
      }
      await assert.rejects(f.service.edit('owner', request, { ...execution, idempotencyKey: 'new-edit' }), { code: 'image_edit_busy' });
      sinon.assert.calledTwice(f.operations.claim);
      sinon.assert.calledTwice(f.provider.editImages);
    } finally { release(); await active; }
  });
});
