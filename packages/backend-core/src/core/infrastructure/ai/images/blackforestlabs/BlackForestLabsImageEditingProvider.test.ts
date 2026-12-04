import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import sharp from 'sharp';
import sinon from 'sinon';
import { ImageEditingError } from '../../../../domain/models/images/ImageEditing.js';
import type { ImageEditingProvider } from '../../../../domain/ports/ai/images/ImageEditingProvider.js';
import type { RemoteMediaFetcher } from '../../../../domain/ports/services/media/RemoteMediaFetcher.js';
import { BlackForestLabsImageEditingProvider } from './BlackForestLabsImageEditingProvider.js';

describe('BlackForestLabsImageEditingProvider', () => {
  const model = 'bfl/flux-3.1-image';
  const pollingUrl = 'https://api.us2.bfl.ai/v1/get_result?id=edit';
  const sample = 'https://delivery.us2.bfl.ai/example.png';
  const sandbox = sinon.createSandbox();
  let cfg: sinon.SinonStubbedInstance<ConfigService>;
  let download: sinon.SinonStub<Parameters<RemoteMediaFetcher['fetch']>, ReturnType<RemoteMediaFetcher['fetch']>>;
  let provider: BlackForestLabsImageEditingProvider;
  let png: Buffer, jpeg: Buffer;
  let input: Parameters<ImageEditingProvider['editImages']>[0];

  before(async () => {
    const source = sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } });
    png = await source.clone().png().toBuffer();
    jpeg = await source.clone().jpeg().toBuffer();
  });

  beforeEach(() => {
    cfg = sandbox.createStubInstance(ConfigService);
    cfg.getOptionalBoolean.withArgs('ai.images.providers.blackforestlabs.enabled').returns(true);
    cfg.getOptionalString.withArgs('ai.images.providers.blackforestlabs.apiKey').returns('key');
    download = sandbox.stub();
    download.resolves({ buffer: png, mimeType: 'application/octet-stream' });
    provider = new BlackForestLabsImageEditingProvider(cfg, { fetch: download });
    input = { model, images: [{ mimeType: 'image/png', data: png }], prompt: 'Turn the house blue',
      numberOfImages: 1, size: 'auto', abortSignal: new AbortController().signal };
  });
  afterEach(() => sandbox.restore());

  function readyJob() {
    const network = sandbox.stub(globalThis, 'fetch');
    network.onFirstCall().resolves(Response.json({ polling_url: pollingUrl }));
    network.onSecondCall().resolves(Response.json({ status: 'Ready', result: { sample } }));
    return network;
  }
  const hasCode = (code: string) => (error: unknown) => error instanceof ImageEditingError && error.code === code;

  it('only exposes the configured editor and its supported output controls', () => {
    const [info] = provider.getModels();
    assert.equal(info.id, model);
    assert.equal(info.maxInputImages, 4);
    assert.equal(info.maxOutputImages, 1);
    assert.equal(info.supportsMask, true);
    assert.deepEqual(info.capabilities?.outputFormats, ['jpeg', 'png']);
    cfg.getOptionalString.withArgs('ai.images.providers.blackforestlabs.apiKey').returns('  ');
    assert.deepEqual(provider.getModels(), []);
    cfg.getOptionalString.withArgs('ai.images.providers.blackforestlabs.apiKey').returns('key');
    cfg.getOptionalBoolean.withArgs('ai.images.providers.blackforestlabs.enabled').returns(false);
    assert.deepEqual(provider.getModels(), []);
  });

  it('sends ordered references, matches the first image by default, and validates the downloaded PNG', async () => {
    const network = readyJob();
    input.images = [input.images[0], { mimeType: 'image/jpeg', data: jpeg }, input.images[0], input.images[0]];
    assert.deepEqual(await provider.editImages(input), [{ data: png, mimeType: 'image/png' }]);
    assert.equal(network.firstCall.args[0], 'https://api.bfl.ai/v1/flux-3.1-image');
    assert.equal(network.firstCall.args[1]?.method, 'POST');
    assert.deepEqual(JSON.parse(String(network.firstCall.args[1]?.body)), {
      prompt: input.prompt, images: input.images.map(image => `data:${image.mimeType};base64,${image.data.toString('base64')}`),
      resolution: 'match_first_image', aspect_ratio: 'match_first_image', output_format: 'png',
    });
    assert.equal(String(network.secondCall.args[0]), pollingUrl);
    assert.equal(download.firstCall.args[0], sample);
    assert.equal(download.firstCall.args[1].abortSignal, input.abortSignal);
    assert.equal(download.firstCall.args[1].maximumBytes, 20_000_000);
  });

  it('keeps the painted selection separate from the ordered target and references', async () => {
    const network = readyJob();
    const mask = await sharp(Buffer.from([0, 255, 127, 0]), { raw: { width: 2, height: 2, channels: 1 } }).png().toBuffer();
    await provider.editImages({ ...input, images: [input.images[0], { mimeType: 'image/jpeg', data: jpeg }],
      mask: { mimeType: 'image/png', data: mask } });
    const body = JSON.parse(String(network.firstCall.args[1]?.body));
    assert.deepEqual(body.images, [`data:image/png;base64,${png.toString('base64')}`, `data:image/jpeg;base64,${jpeg.toString('base64')}`]);
    assert.equal(body.mask, `data:image/png;base64,${mask.toString('base64')}`);
    assert.equal(body.resolution, 'match_first_image');
    assert.equal(body.aspect_ratio, 'match_first_image');
    assert.equal(body.prompt, input.prompt);
  });

  it('orients a masked JPEG to the display dimensions and leaves other references unchanged', async () => {
    const network = readyJob();
    const rotated = await sharp({ create: { width: 1, height: 3, channels: 3, background: 'red' } })
      .withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const mask = await sharp(Buffer.from([0, 255, 0]), { raw: { width: 3, height: 1, channels: 1 } }).png().toBuffer();
    await provider.editImages({ ...input, images: [{ mimeType: 'image/jpeg', data: rotated }, input.images[0]],
      mask: { mimeType: 'image/png', data: mask } });
    const body = JSON.parse(String(network.firstCall.args[1]?.body));
    const oriented = await sharp(Buffer.from(body.images[0].split(',')[1], 'base64')).metadata();
    assert.deepEqual([oriented.format, oriented.width, oriented.height, oriented.orientation], ['png', 3, 1, undefined]);
    assert.equal(body.images[1], `data:image/png;base64,${png.toString('base64')}`);
  });

  it('sends exact dimensions and returns a validated JPEG', async () => {
    const network = readyJob();
    download.resolves({ buffer: jpeg, mimeType: 'application/octet-stream' });
    assert.deepEqual(await provider.editImages({ ...input, size: '11600x1450', outputFormat: 'jpeg' }), [{ data: jpeg, mimeType: 'image/jpeg' }]);
    const body = JSON.parse(String(network.firstCall.args[1]?.body));
    assert.equal(body.width, 11600);
    assert.equal(body.height, 1450);
    assert.equal(body.output_format, 'jpeg');
    assert.equal(body.resolution, undefined);
    assert.equal(body.aspect_ratio, undefined);
  });

  it('rejects unavailable models, unsupported options and reference limits before sending a request', async () => {
    const network = sandbox.stub(globalThis, 'fetch');
    await assert.rejects(provider.editImages({ ...input, model: 'bfl/flux-2-pro' }), hasCode('image_edit_unavailable'));
    for (const override of [
      { images: [] }, { images: Array(5).fill(input.images[0]) }, { numberOfImages: 2 }, { size: '16x16' as const },
      { outputFormat: 'gif' as const }, { background: 'transparent' as const },
      { mask: { data: jpeg, mimeType: 'image/jpeg' } },
      { images: [{ data: png, mimeType: 'image/gif' }] }, { images: [{ data: Buffer.alloc(20_000_001), mimeType: 'image/png' }] },
    ]) {
      await assert.rejects(provider.editImages({ ...input, ...override }), hasCode('image_edit_invalid_request'));
    }
    sinon.assert.notCalled(network);
    sinon.assert.notCalled(download);
  });

  it('does not issue a second submission on a provider rejection, moderation or unconfirmed result', async () => {
    const network = sandbox.stub(globalThis, 'fetch');
    for (const [status, code] of [[403, 'image_edit_access_denied'], [402, 'image_edit_rate_limited'],
      [422, 'image_edit_provider_rejected'], [503, 'image_edit_outcome_unknown']] as const) {
      network.reset();
      network.resolves(new Response(null, { status }));
      await assert.rejects(provider.editImages(input), hasCode(code));
      sinon.assert.calledOnce(network);
    }
    for (const [status, code] of [['Content Moderated', 'image_edit_content_filtered'], ['Error', 'image_edit_outcome_unknown']]) {
      network.reset();
      network.onFirstCall().resolves(Response.json({ polling_url: pollingUrl }));
      network.onSecondCall().resolves(Response.json({ status }));
      await assert.rejects(provider.editImages(input), hasCode(code));
      sinon.assert.calledTwice(network);
    }
    sinon.assert.notCalled(download);
  });

  it('rejects malformed and wrong-format downloads even if labelled PNG', async () => {
    for (const buffer of [Buffer.from('invalid'), jpeg]) {
      const network = readyJob();
      download.resolves({ buffer, mimeType: 'image/png' });
      await assert.rejects(provider.editImages(input), hasCode('image_edit_invalid_output'));
      network.restore();
    }
  });

  it('honors cancellation before submission and during the output download', async () => {
    const network = readyJob();
    await assert.rejects(provider.editImages({ ...input, abortSignal: AbortSignal.abort() }), { name: 'AbortError' });
    sinon.assert.notCalled(network);
    const controller = new AbortController();
    download.callsFake(async () => { controller.abort(); return { buffer: png, mimeType: 'image/png' }; });
    await assert.rejects(provider.editImages({ ...input, abortSignal: controller.signal }), { name: 'AbortError' });
    sinon.assert.calledTwice(network);
    assert.equal(download.firstCall.args[1].abortSignal, controller.signal);
  });

  it('stops polling a submitted edit when the caller cancels', async () => {
    const controller = new AbortController();
    const network = sandbox.stub(globalThis, 'fetch');
    network.onFirstCall().resolves(Response.json({ polling_url: pollingUrl }));
    network.onSecondCall().callsFake(async () => {
      controller.abort();
      return Response.json({ status: 'Pending' });
    });
    await assert.rejects(provider.editImages({ ...input, abortSignal: controller.signal }), { name: 'AbortError' });
    sinon.assert.calledTwice(network);
    sinon.assert.notCalled(download);
  });
});
