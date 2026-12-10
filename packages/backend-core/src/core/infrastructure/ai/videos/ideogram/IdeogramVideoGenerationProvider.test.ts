import 'reflect-metadata';
import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import sinon from 'sinon';
import { IdeogramApi } from '../../ideogram/IdeogramApi.js';
import { IdeogramVideoGenerationProvider } from './IdeogramVideoGenerationProvider.js';

describe('Ideogram video generation', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('ai.videos.providers.ideogram.apiKey').returns('test-key');
    config.getOptionalBoolean.returns(true);
    const mp4 = Buffer.from('00000018667479706d703432', 'hex');
    const download = sandbox.stub().resolves({ buffer: mp4 });
    const api = sandbox.stub(IdeogramApi.prototype, 'request').resolves({ generation_id: 'submitted-once' });
    const poll = sandbox.stub(IdeogramApi.prototype, 'waitForVideo').resolves({
      status: 'completed', data: [{ url: 'https://media.example/video.mp4' }],
    });
    return { provider: new IdeogramVideoGenerationProvider(config, { fetch: download }), api, poll, mp4, download };
  }

  it('submits JSON and polls the returned generation without a second submission', async () => {
    const { provider, api, poll, mp4, download } = fixture();
    const result = await provider.generateVideo({ model: 'ideogram/seedance-2-5', prompt: 'A boat drifts',
      resolution: '480p', aspectRatio: '16:9', audio: false });
    assert.deepEqual(result, mp4);
    sinon.assert.calledOnceWithMatch(api, '/video/generate/seedance-2-5-text-to-video', sinon.match.instanceOf(AbortSignal),
      { prompt: 'A boat drifts', resolution: '480p', aspect_ratio: '16x9', duration: 5, generate_audio: false });
    sinon.assert.calledOnceWithMatch(poll, 'submitted-once');
    sinon.assert.calledOnceWithMatch(download, 'https://media.example/video.mp4');
  });

  it('keeps first and last frames in timeline order in Kling multipart requests', async () => {
    const { provider, api } = fixture();
    await provider.generateVideo({ model: 'ideogram/kling-4', prompt: 'A boat drifts', references: [
      { role: 'lastFrame', mediaId: 'last', bytes: Buffer.from('last'), mimeType: 'image/png' },
      { role: 'firstFrame', mediaId: 'first', bytes: Buffer.from('first'), mimeType: 'image/png' },
    ] });
    const [path, , form] = api.firstCall.args;
    assert.equal(path, '/video/generate/kling-4');
    assert.ok(form instanceof FormData);
    assert.deepEqual(await Promise.all(form.getAll('frames').map(async frame => {
      assert.ok(frame instanceof Blob);
      return frame.text();
    })), ['first', 'last']);
    assert.equal(form.has('aspect_ratio'), false);
  });
});
