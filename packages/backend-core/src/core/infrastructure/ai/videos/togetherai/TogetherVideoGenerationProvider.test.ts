import 'reflect-metadata';
import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import sinon from 'sinon';
import { TogetherVideoGenerationProvider } from './TogetherVideoGenerationProvider.js';

describe('Together AI video generation', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  it('keeps Seedance text-only and sends its original video payload and download request', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('ai.videos.providers.togetherai.enabled').returns(true);
    config.getOptionalString.withArgs('ai.videos.providers.togetherai.apiKey').returns('test');
    const provider = new TogetherVideoGenerationProvider(config);
    const [model] = provider.getModels();
    const input = { prompt: 'Sailboat', model: model.id };
    const transfer = sandbox.stub(globalThis, 'fetch');
    await assert.rejects(provider.generateVideo({ ...input, duration: 45 }), {
      code: 'invalid_video_options',
    });
    await assert.rejects(
      provider.generateVideo({
        ...input,
        references: [
          { mediaId: 'lake', role: 'reference', bytes: Buffer.alloc(1), mimeType: 'image/png' },
        ],
      }),
      { code: 'invalid_video_options' },
    );
    sinon.assert.notCalled(transfer);
    const url = 'https://api.together.ai/shrt/example';
    transfer
      .onFirstCall()
      .resolves(Response.json({ id: 'job-1', status: 'completed', outputs: { video_url: url } }));
    const mp4 = Buffer.from([0, 0, 0, 24, 102, 116, 121, 112]);
    transfer
      .onSecondCall()
      .resolves(new Response(mp4, { headers: { 'Content-Type': 'video/mp4' } }));
    assert.deepEqual(await provider.generateVideo(input), mp4);
    assert.deepEqual(JSON.parse(String(transfer.firstCall.args[1]?.body)), {
      model: 'ByteDance/Seedance-1.0-lite',
      prompt: 'Sailboat',
      width: 864,
      height: 480,
      seconds: '5',
    });
    assert.equal(transfer.secondCall.args[0]?.toString(), url);
    assert.equal(transfer.secondCall.args[1]?.headers, undefined);
    sinon.assert.calledTwice(transfer);
  });
});
