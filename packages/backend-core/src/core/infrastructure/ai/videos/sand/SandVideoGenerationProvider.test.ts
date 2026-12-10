import 'reflect-metadata';
import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import sinon from 'sinon';
import { SandVideoApi } from './SandVideoApi.js';
import { SandVideoGenerationProvider } from './SandVideoGenerationProvider.js';

describe('Sand AI MAGI-2', () => {
  const sandbox = sinon.createSandbox();
  const generationId = '9223372036854775806';
  const videoUrl = 'https://media.example/video.mp4';
  const mp4 = Buffer.from('00000018667479706d703432', 'hex');

  afterEach(() => sandbox.restore());

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('ai.videos.providers.sand-ai.apiKey').returns('fixture-key');
    config.getOptionalBoolean.withArgs('ai.videos.providers.sand-ai.enabled').returns(true);
    const download = sandbox.stub().resolves({ buffer: mp4 });
    const fetch = sandbox.stub(globalThis, 'fetch');
    const poll = sandbox.stub(SandVideoApi.prototype, 'waitForGeneration').resolves({
      id: generationId, status: 'succeeded', output: { videoUrl }, error: null,
    });
    return { config, provider: new SandVideoGenerationProvider(config, { fetch: download }), fetch, poll, download };
  }

  it('advertises native image guidance only when the provider is enabled', () => {
    const { config, provider } = fixture();
    const [model] = provider.getModels();
    assert.equal(model.id, 'sand-ai/magi-2');
    assert.equal(model.capabilities.firstLastFrames, false);
    assert.equal(model.capabilities.referenceImages, true);
    assert.deepEqual(model.capabilities.resolutions, ['1080p']);
    config.getOptionalBoolean.returns(false);
    config.getOptionalBoolean.withArgs('ai.videos.providers.sand-ai.enabled').returns(false);
    assert.deepEqual(provider.getModels(), []);
  });

  it('preserves the full numeric asset ID when submitting a guided video', async () => {
    const { config, provider, fetch, poll, download } = fixture();
    config.getOptionalString.withArgs('ai.videos.providers.sand-ai.apiUrl').returns('https://api.sand.ai/v2/');
    fetch.onFirstCall().resolves(new Response('{"id":9223372036854775807}'));
    fetch.onSecondCall().resolves(Response.json({ id: generationId }, { status: 202 }));
    const video = await provider.generateVideo({
      model: 'sand-ai/magi-2', prompt: 'A ferry leaves the harbor', aspectRatio: '16:9', duration: 5, audio: false,
      references: [{ mediaId: 'harbor', role: 'reference', mimeType: 'image/png', bytes: Buffer.from('image') }],
    });
    assert.deepEqual(video, mp4);
    const [uploadUrl, upload] = fetch.firstCall.args;
    assert.equal(uploadUrl, 'https://api.sand.ai/v1/assets');
    assert.ok(upload?.body instanceof FormData);
    assert.ok(upload.body.get('file') instanceof Blob);
    assert.equal(fetch.secondCall.args[0], 'https://api.sand.ai/v2/generations');
    assert.deepEqual(JSON.parse(String(fetch.secondCall.args[1]?.body)), {
      model: 'magi-2',
      parts: [
        { type: 'text', text: 'A ferry leaves the harbor' },
        { type: 'reference_image', image: { assetId: '9223372036854775807' } },
      ],
      duration: 5, aspectRatio: '16:9', resolution: '1080p', generateAudio: false,
    });
    sinon.assert.calledOnceWithMatch(poll, generationId);
    sinon.assert.calledOnceWithMatch(download, videoUrl, sinon.match({ defaultMimeType: 'video/mp4' }));
  });

  it('reuses the known generation from an error response without resubmitting', async () => {
    const { provider, fetch, poll } = fixture();
    fetch.resolves(Response.json({ code: 'internal_error', details: { generation_id: generationId } }, { status: 500 }));
    await provider.generateVideo({ prompt: 'A toy train rounds a bend' });
    sinon.assert.calledOnce(fetch);
    sinon.assert.calledOnceWithMatch(poll, generationId);
  });

  it('distinguishes exhausted credits from an uncertain provider submission', async () => {
    const { provider, fetch, poll } = fixture();
    fetch.onFirstCall().resolves(Response.json({ code: 'insufficient_credits' }, { status: 400 }));
    fetch.onSecondCall().rejects(new TypeError('Lost response'));
    await assert.rejects(provider.generateVideo({ prompt: 'A ferry' }), { status: 402, uncertain: false });
    await assert.rejects(provider.generateVideo({ prompt: 'A boat' }), { status: 502, uncertain: true });
    sinon.assert.calledTwice(fetch);
    sinon.assert.notCalled(poll);
  });

  it('rejects frame roles before uploading any media', async () => {
    const { provider, fetch } = fixture();
    await assert.rejects(provider.generateVideo({
      prompt: 'A ferry', references: [{ mediaId: 'frame', role: 'firstFrame', mimeType: 'image/png', bytes: Buffer.from('image') }],
    }), { code: 'invalid_video_options' });
    sinon.assert.notCalled(fetch);
  });
});
