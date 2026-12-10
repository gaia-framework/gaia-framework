import 'reflect-metadata';
import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import sinon from 'sinon';
import { FLUX_VIDEO_MODEL, validateVideoOptions, type ResolvedVideoReference } from '../../../../domain/models/videos/VideoGenerationRequest.js';
import { createFluxVideoRequest } from './FluxVideoRequest.js';
import { BlackForestLabsVideoProvider } from './BlackForestLabsVideoProvider.js';

describe('FLUX 3.1 Video', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function reference(name: string, mimeType: string, role: ResolvedVideoReference['role'] = 'reference'): ResolvedVideoReference {
    return { mediaId: name, role, mimeType, bytes: Buffer.from(name) };
  }

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('ai.videos.providers.blackforestlabs.enabled').returns(true);
    config.getOptionalString.withArgs('ai.videos.providers.blackforestlabs.apiKey').returns('test-key');
    const download = sandbox.stub().resolves({ buffer: Buffer.from('0000ftypisom') });
    const provider = new BlackForestLabsVideoProvider(config, { fetch: download });
    return { provider, config, download };
  }

  it('maps controls for text or a single opening frame', () => {
    assert.deepEqual(JSON.parse(JSON.stringify(createFluxVideoRequest({ prompt: 'Text' }))), { prompt: 'Text' });
    const frame = createFluxVideoRequest({
      prompt: 'Animate', renderMode: 'fast', duration: -1, aspectRatio: 'adaptive', resolution: '1440p',
      references: [reference('frame', 'image/png', 'firstFrame')],
    });
    assert.deepEqual(frame, {
      prompt: 'Animate', mode: 'fast', aspect_ratio: 'auto', duration: 'auto',
      resolution: 'qhd', start_frame: 'data:image/png;base64,ZnJhbWU=',
    });
  });

  it('sends mixed inputs in order and treats editing as a video-reference workflow', () => {
    const image = reference('image', 'image/png');
    const audio = reference('audio', 'audio/mpeg');
    const video = reference('video', 'video/mp4');
    const output = createFluxVideoRequest({
      prompt: 'Edit Video 1', operation: 'edit', resolution: '4k', aspectRatio: '2:1', duration: 20,
      references: [audio, video, image],
    });
    assert.equal(output.resolution, 'uhd');
    assert.equal(output.aspect_ratio, '2:1');
    assert.equal(output.duration, 20);
    assert.ok('references' in output);
    assert.deepEqual(output.references.map(ref => ref.type), ['audio', 'video', 'image']);
    assert.ok(output.references[0].base64.startsWith('data:audio/mpeg;base64,'));
    assert.throws(() => createFluxVideoRequest({ prompt: 'Edit', operation: 'edit', references: [image] }),
      { code: 'invalid_video_options' });
  });

  it('enforces model-specific reference, resolution and duration constraints', () => {
    const images = Array.from({ length: 9 }, (_, index) => reference(String(index), 'image/png'));
    const start = reference('start', 'image/png', 'firstFrame');
    assert.doesNotThrow(() => createFluxVideoRequest({ prompt: 'Mix', references: images.slice(0, 8) }));
    assert.throws(() => createFluxVideoRequest({ prompt: 'Mix', references: images }));
    assert.throws(() => createFluxVideoRequest({ prompt: 'Mix', references: [start, ...images.slice(0, 1)] }));
    assert.throws(() => createFluxVideoRequest({ prompt: 'Extend', operation: 'extend' }));
    assert.throws(() => validateVideoOptions(FLUX_VIDEO_MODEL, { audio: false }));
    assert.throws(() => validateVideoOptions(FLUX_VIDEO_MODEL, { duration: 21 }));
    assert.throws(() => validateVideoOptions('vidu/viduq3-pro', { renderMode: 'fast' }));
  });

  it('submits once, polls with the key and downloads through the media fetcher', async () => {
    const { provider, config, download } = fixture();
    assert.deepEqual(provider.getModels().map(model => model.id), [FLUX_VIDEO_MODEL]);
    const fetch = sandbox.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(Response.json({ polling_url: 'https://api.us.bfl.ai/v1/get_result?id=synthetic' }));
    fetch.onSecondCall().resolves(Response.json({ status: 'Ready', result: { sample: 'https://media.example/clip.mp4' } }));
    assert.deepEqual(await provider.generateVideo({ model: FLUX_VIDEO_MODEL, prompt: 'Sailboat' }), Buffer.from('0000ftypisom'));
    assert.equal(fetch.firstCall.args[0], 'https://api.bfl.ai/v1/flux-3.1-video');
    assert.equal(new Headers(fetch.secondCall.args[1]?.headers).get('x-key'), 'test-key');
    assert.equal(download.firstCall.args[0], 'https://media.example/clip.mp4');
    config.getOptionalBoolean.withArgs('ai.videos.providers.blackforestlabs.enabled').returns(false);
    assert.deepEqual(provider.getModels(), []);
  });

  it('allows larger UHD downloads while preserving the limit for other resolutions', async () => {
    const { provider, download } = fixture();
    const fetch = sandbox.stub(globalThis, 'fetch');
    fetch.withArgs('https://api.bfl.ai/v1/flux-3.1-video').callsFake(async () =>
      Response.json({ polling_url: 'https://api.us.bfl.ai/v1/get_result?id=synthetic' }),
    );
    fetch.callsFake(async () => Response.json({ status: 'Ready', result: { sample: 'https://media.example/clip.mp4' } }));
    await provider.generateVideo({ prompt: 'Sailboat', duration: 20, resolution: '4k' });
    await provider.generateVideo({ prompt: 'Sailboat', duration: 20, resolution: '1440p' });
    assert.deepEqual(download.args.map(([, options]) => options.maximumBytes), [256 * 1024 ** 2, 128 * 1024 ** 2]);
  });

  it('explains a rate-limited submission and does not retry it', async () => {
    const { provider, download } = fixture();
    const fetch = sandbox.stub(globalThis, 'fetch').resolves(Response.json({}, { status: 429 }));
    await assert.rejects(provider.generateVideo({ prompt: 'Sailboat' }), {
      code: 'video_provider_rejected',
      status: 429,
      uncertain: false,
      message: 'Black Forest Labs is limiting new video requests. Wait for any active renders to finish, then try again in a moment.',
    });
    sinon.assert.calledOnce(fetch);
    sinon.assert.notCalled(download);
  });

  it('never sends the key to an unrelated polling host', async () => {
    const { provider, download } = fixture();
    const fetch = sandbox.stub(globalThis, 'fetch').resolves(Response.json({ polling_url: 'https://another.example/poll' }));
    await assert.rejects(provider.generateVideo({ prompt: 'Sailboat' }), { uncertain: true });
    sinon.assert.calledOnce(fetch);
    sinon.assert.notCalled(download);
  });
});
