import 'reflect-metadata';
import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import sharp from 'sharp';
import sinon from 'sinon';
import { viduVideoModels, VideoGenerationFailure } from '../../../../domain/models/videos/VideoGenerationRequest.js';
import { ViduVideoGenerationProvider } from './ViduVideoGenerationProvider.js';
import { createViduRequest } from './ViduVideoRequest.js';

describe('Vidu video generation', () => {
  const sandbox = sinon.createSandbox();

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    config.getOptionalString.withArgs('ai.videos.providers.vidu.apiKey').returns('test-key');
    const download = sandbox.stub();
    const provider = new ViduVideoGenerationProvider(config, { fetch: download });

    return { config, provider, download };
  }

  afterEach(() => sandbox.restore());

  it('lists the three configured models only when enabled with a key', () => {
    const { config, provider } = fixture();
    assert.deepEqual(provider.getModels().map(model => model.id), [...viduVideoModels]);

    for (const model of provider.getModels()) {
      assert.equal(model.capabilities.durationControl, true);
      assert.deepEqual(model.capabilities.durationSeconds, {
        textToVideo: model.id === 'vidu/viduq4-preview'
          ? { min: 5, max: 15, default: 5, allowedValues: [5, 10, 15] }
          : { min: 1, max: 16, default: 5 },
        imageToVideo: { min: model.id === 'vidu/viduq4-preview' ? 3 : 1, max: 16, default: 5 },
      });
    }

    config.getOptionalBoolean.returns(false);
    assert.deepEqual(provider.getModels(), []);

    config.getOptionalBoolean.returns(true);
    config.getOptionalString.withArgs('ai.videos.providers.vidu.apiKey').returns(' ');
    assert.deepEqual(provider.getModels(), []);
  });

  for (const model of viduVideoModels) {
    it(`builds text and first-frame requests for ${model}`, async () => {
      const bytes = await sharp({ create: { width: 256, height: 256, channels: 3, background: '#08c' } }).png().toBuffer();
      const frame = { mediaId: 'saved', role: 'firstFrame' as const, bytes, mimeType: 'image/png' };

      const text = await createViduRequest(model, { prompt: 'A sailboat turns', aspectRatio: '9:16' });
      assert.equal(text.route, 'text2video');
      assert.ok('aspect_ratio' in text.body);
      assert.equal(text.body.aspect_ratio, '9:16');
      assert.equal(text.body.model, model.slice(5));
      assert.equal(text.body.duration, 5);

      const longText = createViduRequest(model, { prompt: 'A sailboat turns', duration: 16 });
      if (model === 'vidu/viduq4-preview') {
        await assert.rejects(longText, { code: 'invalid_video_options' });
        for (const duration of [10, 15]) {
          const request = await createViduRequest(model, { prompt: 'A sailboat turns', duration });
          assert.equal(request.body.duration, duration);
        }
      } else {
        assert.equal((await longText).body.duration, 16);
      }

      const image = await createViduRequest(model, { prompt: 'Animate the sail', duration: 16, references: [frame] });
      assert.equal(image.route, 'img2video');
      assert.equal(image.body.duration, 16);
      assert.ok('images' in image.body);
      assert.deepEqual(image.body.images, [`data:image/png;base64,${bytes.toString('base64')}`]);
      assert.equal(image.body.is_rec, false);
      assert.equal('aspect_ratio' in image.body, false);

      const guidance = createViduRequest(model, {
        prompt: 'Combine the images', aspectRatio: '9:16',
        references: [{ ...frame, role: 'reference' }, { ...frame, mediaId: 'second', role: 'reference' }],
      });
      if (model === 'vidu/viduq4-preview') {
        const guided = await guidance;
        assert.equal(guided.route, 'reference2video');
        assert.ok('images' in guided.body);
        assert.equal(guided.body.images.length, 2);
        assert.equal(guided.body.aspect_ratio, '9:16');

        const finalBytes = await sharp(bytes).negate().png().toBuffer();
        const last = { ...frame, bytes: finalBytes, mediaId: 'last', role: 'lastFrame' as const };
        const paired = await createViduRequest(model, { prompt: 'Dissolve', references: [last, frame] });
        assert.equal(paired.route, 'start-end2video');
        assert.ok('images' in paired.body);
        assert.deepEqual(paired.body.images, [bytes, finalBytes].map(b => 'data:image/png;base64,' + b.toString('base64')));
        await assert.rejects(createViduRequest(model, { prompt: 'Dissolve', references: [last] }));
        await assert.rejects(createViduRequest(model, { prompt: 'Mix', references: [frame, { ...last, role: 'reference' }] }));
      } else {
        await assert.rejects(guidance);
      }
      await assert.rejects(createViduRequest(model, { prompt: 'x', references: [frame], aspectRatio: '9:16' }));
    });
  }

  it('submits once and retrieves the result through the media fetcher', async () => {
    const { provider, download } = fixture();
    const fetch = sandbox.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(Response.json({ task_id: 'task-123' }));
    fetch.onSecondCall().resolves(Response.json({
      id: 'task-123', state: 'success', creations: [{ url: 'https://media.example/video.mp4' }],
    }));

    const buffer = Buffer.from('0000ftypisom');
    download.resolves({ buffer });
    assert.deepEqual(await provider.generateVideo({ model: viduVideoModels[0], prompt: 'Sailboat' }), buffer);

    assert.equal(String(fetch.firstCall.args[0]), 'https://api.vidu.com/ent/v2/text2video');
    assert.equal(String(fetch.secondCall.args[0]), 'https://api.vidu.com/ent/v2/tasks/task-123/creations');
    assert.equal(new Headers(fetch.firstCall.args[1]?.headers).get('Authorization'), 'Token test-key');
    assert.equal(download.firstCall.args[0], 'https://media.example/video.mp4');
  });

  it('retries transient task reads and downloads without resubmitting the paid job', async () => {
    const { provider, download } = fixture();
    const fetch = sandbox.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(Response.json({ task_id: 'clip' }));
    fetch.onSecondCall().resolves(new Response(null, { status: 503 }));
    fetch.onThirdCall().resolves(Response.json({
      id: 'clip', state: 'success', creations: [{ url: 'https://media.example/clip.mp4' }],
    }));

    const unavailable = Object.assign(new Error('Unavailable'), { status: 503 });
    download.onFirstCall().rejects(new Error('Download failed', { cause: unavailable }));
    download.onSecondCall().resolves({ buffer: Buffer.from('0000ftypisom') });

    await provider.generateVideo({ prompt: 'A paper sailboat', duration: 16 });

    assert.deepEqual(fetch.getCalls().map(call => call.args[1]?.method), ['POST', 'GET', 'GET']);
    sinon.assert.calledTwice(download);
  });

  it('reports a failed task without downloading or creating another job', async () => {
    const { provider, download } = fixture();
    const fetch = sandbox.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(Response.json({ task_id: 'clip' }));
    fetch.onSecondCall().resolves(Response.json({ id: 'clip', state: 'failed' }));

    await assert.rejects(provider.generateVideo({ prompt: 'A sailboat' }), { code: 'video_provider_failed' });
    sinon.assert.calledTwice(fetch);
    sinon.assert.notCalled(download);
  });

  it('rejects oversized first frames before upload', async () => {
    const { provider } = fixture();
    const fetch = sandbox.stub(globalThis, 'fetch');

    for (const [model, bytes] of [[viduVideoModels[0], 10_000_000], [viduVideoModels[2], 15_000_000]] as const) {
      const frame = { mediaId: 'saved', role: 'firstFrame' as const, bytes: Buffer.alloc(bytes), mimeType: 'image/png' };
      await assert.rejects(provider.generateVideo({ prompt: 'Animate', model, references: [frame] }),
        { code: 'video_reference_limit' });
    }

    sinon.assert.notCalled(fetch);
  });

  it('identifies an explicit billing rejection without repeating the paid request', async () => {
    const { provider } = fixture();
    const fetch = sandbox.stub(globalThis, 'fetch')
      .resolves(Response.json({ message: 'insufficient credits' }, { status: 400 }));

    await assert.rejects(provider.generateVideo({ model: viduVideoModels[2], prompt: 'A boat' }),
      (error: unknown) => error instanceof VideoGenerationFailure && error.status === 402 && !error.uncertain);
    sinon.assert.calledOnce(fetch);
  });

  it('requests cancellation of the known task when polling is aborted', async () => {
    const { provider, download } = fixture();
    const abort = new AbortController();
    const fetch = sandbox.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(Response.json({ task_id: 'pending' }));
    fetch.onSecondCall().callsFake(async () => {
      abort.abort();
      throw abort.signal.reason;
    });
    fetch.onThirdCall().resolves(new Response(null, { status: 204 }));

    await assert.rejects(provider.generateVideo({ prompt: 'A boat', abortSignal: abort.signal }),
      (error: unknown) => error instanceof VideoGenerationFailure && error.code === 'video_cancelled' && error.uncertain);

    assert.equal(String(fetch.thirdCall.args[0]), 'https://api.vidu.com/ent/v2/tasks/pending/cancel');
    assert.equal(fetch.thirdCall.args[1]?.method, 'POST');
    sinon.assert.notCalled(download);
  });

  it('rejects an overlong Turbo text prompt before submitting and never repeats a failed creation', async () => {
    const { provider } = fixture();
    const fetch = sandbox.stub(globalThis, 'fetch').resolves(new Response(null, { status: 403 }));

    await assert.rejects(provider.generateVideo({ model: viduVideoModels[1], prompt: 'x'.repeat(5001) }));
    sinon.assert.notCalled(fetch);

    await assert.rejects(provider.generateVideo({ prompt: 'A boat' }),
      (error: unknown) => error instanceof VideoGenerationFailure && error.status === 403);
    sinon.assert.calledOnce(fetch);
  });
});
