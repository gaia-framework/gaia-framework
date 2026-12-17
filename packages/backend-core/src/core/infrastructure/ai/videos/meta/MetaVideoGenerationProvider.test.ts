import 'reflect-metadata';
import assert from 'node:assert/strict';
import timers from 'node:timers/promises';
import { ConfigService } from '@gaia-framework/config';
import sinon from 'sinon';
import { MetaVideoGenerationProvider } from './MetaVideoGenerationProvider.js';

function box(type: string, data: Buffer, extended = false) {
  const header = Buffer.alloc(extended ? 16 : 8);
  const length = header.length + data.length;
  header.writeUInt32BE(extended ? 1 : length);
  header.write(type, 4);
  if (extended) header.writeBigUInt64BE(BigInt(length), 8);

  return Buffer.concat([header, data]);
}

function movie(handler: string) {
  const payload = Buffer.concat([Buffer.alloc(8), Buffer.from(handler)]);
  return box('moov', box('trak', box('mdia', box('hdlr', payload))));
}

describe('Meta Muse Video 2 generation', () => {
  const sandbox = sinon.createSandbox();
  const base = 'https://api.meta.ai/v1/videos';
  const job = { id: 'video_fixture', status: 'completed' };
  const fileType = box('ftyp', Buffer.from('mp42\0\0\0\0'));
  const mediaData = box('mdat', Buffer.from([1, 2, 3]));
  const mp4 = Buffer.concat([fileType, movie('vide'), mediaData]);

  afterEach(() => sandbox.restore());

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('ai.videos.providers.meta.apiKey').returns('fixture-key');
    config.getOptionalBoolean.withArgs('ai.videos.providers.meta.enabled').returns(true);
    const fetch = sandbox.stub(globalThis, 'fetch');
    const pause = sandbox.stub(timers, 'setTimeout').resolves();
    return { config, fetch, pause, provider: new MetaVideoGenerationProvider(config) };
  }

  it('lists Muse Video only when enabled and configured, honoring storage upload limits', () => {
    const { config, provider } = fixture();
    config.getOptionalNumber.withArgs('objectStorage.maxAudioUploadBytes').returns(32 * 1024 ** 2);
    const [model] = provider.getModels();

    assert.equal(model.id, 'meta/muse-video-2.0');
    assert.equal(model.capabilities?.maxReferences, 31);
    assert.equal(model.capabilities?.maxVideoUploadBytes, 128 * 1024 ** 2);
    assert.equal(model.capabilities?.maxAudioUploadBytes, 32 * 1024 ** 2);
    assert.deepEqual(model.capabilities?.audioReferenceModes, ['reference', 'voice', 'soundtrack']);
    assert.equal(model.capabilities?.audioAlwaysOn, true);
    assert.equal(model.capabilities?.videoExtension, true);
    assert.equal(model.capabilities?.videoEditing, true);

    config.getOptionalBoolean.withArgs('ai.videos.providers.meta.enabled').returns(false);
    assert.deepEqual(provider.getModels(), []);
    config.getOptionalBoolean.withArgs('ai.videos.providers.meta.enabled').returns(true);
    config.getOptionalString.withArgs('ai.videos.providers.meta.apiKey').returns('  ');
    assert.deepEqual(provider.getModels(), []);
  });

  it('submits JSON once, polls by job status and downloads authenticated MP4 content', async () => {
    const { provider, fetch, pause } = fixture();
    fetch.onFirstCall().resolves(Response.json({ ...job, status: 'queued' }));
    fetch.onSecondCall().resolves(Response.json({ ...job, status: 'in_progress', progress: 100 }));
    fetch.onThirdCall().resolves(Response.json({ ...job, progress: 0 }));
    fetch.onCall(3).resolves(new Response(mp4));

    const result = await provider.generateVideo({ prompt: 'A paper rocket takes off.', userId: 'fixture-user' });

    assert.deepEqual(result, mp4);
    assert.deepEqual(fetch.getCalls().map(call => call.args[0]), [
      base, base + '/video_fixture', base + '/video_fixture', base + '/video_fixture/content',
    ]);
    assert.deepEqual(pause.getCalls().map(call => call.args[0]), [15_000, 15_000]);
    for (const [, init] of fetch.args) {
      assert.equal(init?.redirect, 'error');
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture-key');
    }

    const request = fetch.firstCall.args[1];
    assert.equal(request?.method, 'POST');
    assert.equal(new Headers(request?.headers).get('Content-Type'), 'application/json');
    const { safety_identifier, ...body } = JSON.parse(String(request?.body));
    assert.match(safety_identifier, /^[a-f0-9]{64}$/);
    assert.deepEqual(body, {
      model: 'muse-video-2.0', prompt: 'A paper rocket takes off.', duration: 10, ratio: '16:9', resolution: '720p',
    });
  });

  it('recovers from a transient read and never resubmits the paid request', async () => {
    const { provider, fetch, config } = fixture();
    config.getOptionalString.withArgs('ai.videos.providers.meta.apiUrl').returns('https://meta.example/v1/');
    fetch.onFirstCall().resolves(Response.json({ ...job, status: 'queued' }));
    fetch.onSecondCall().resolves(new Response(null, { status: 429 }));
    fetch.onThirdCall().resolves(Response.json(job));
    fetch.onCall(3).rejects(new TypeError('Connection reset'));
    fetch.onCall(4).resolves(new Response(mp4));

    await provider.generateVideo({ prompt: 'A rocket' });
    assert.equal(fetch.firstCall.args[0], 'https://meta.example/v1/videos');
    assert.equal(fetch.args.filter(([, init]) => init?.method === 'POST').length, 1);
    assert.equal(fetch.callCount, 5);
  });

  it('rejects unsafe endpoints, mismatched models and unsupported options before submission', async () => {
    const { provider, config, fetch } = fixture();
    await assert.rejects(provider.generateVideo({ prompt: 'Hi', model: 'meta/unknown' }), { code: 'video_model_unavailable' });
    await assert.rejects(provider.generateVideo({ prompt: 'Hi', duration: 31 }), { code: 'invalid_video_options' });
    await assert.rejects(provider.generateVideo({ prompt: 'Hi', audio: false }), { code: 'invalid_video_options' });

    for (const url of ['not a URL', 'http://untrusted.example', 'https://meta.example/?token=x']) {
      config.getOptionalString.withArgs('ai.videos.providers.meta.apiUrl').returns(url);
      await assert.rejects(provider.generateVideo({ prompt: 'Hi' }), { code: 'video_model_unavailable' });
    }
    sinon.assert.notCalled(fetch);
  });

  it('keeps transport failures uncertain and does not include upstream content in errors', async () => {
    const { provider, fetch } = fixture();
    fetch.onFirstCall().rejects(new TypeError('Lost response'));
    fetch.onSecondCall().resolves(Response.json({ error: { code: 'content_policy_violation', message: 'private' } }, { status: 400 }));
    fetch.onThirdCall().resolves(Response.json({ ...job, status: 'failed', error: { code: 'content_policy_violation', message: 'private' } }));
    fetch.onCall(3).resolves(Response.json({ ...job, status: 'failed', error: { code: 'service_overloaded', retryable: true } }));

    const generate = () => provider.generateVideo({ prompt: 'Hi' });
    await assert.rejects(generate(), { status: 502, uncertain: true });
    for (let i = 0; i < 2; i++) {
      await assert.rejects(generate(), { status: 400, code: 'video_provider_rejected', uncertain: false, message: /^Meta declined.*references\.$/ });
    }
    await assert.rejects(generate(), { status: 502, uncertain: false });
    sinon.assert.callCount(fetch, 4);
  });

  it('rejects malformed IDs, mismatched polling results, oversized content and invalid MP4 output', async () => {
    const { provider, fetch } = fixture();
    fetch.onFirstCall().resolves(Response.json({ ...job, id: '../unsafe' }));
    fetch.onSecondCall().resolves(Response.json({ ...job, status: 'queued' }));
    fetch.onThirdCall().resolves(Response.json({ ...job, id: 'other' }));
    fetch.onCall(3).resolves(Response.json(job));
    fetch.onCall(4).resolves(new Response(mp4, { headers: { 'content-length': String(129 * 1024 ** 2) } }));
    fetch.onCall(5).resolves(Response.json(job));
    fetch.onCall(6).resolves(new Response('Invalid MP4'));

    for (let i = 0; i < 4; i++) {
      await assert.rejects(provider.generateVideo({ prompt: 'Hi' }), { status: 502, uncertain: true });
    }
    sinon.assert.callCount(fetch, 7);
  });

  it('rejects partial transfers, broken boxes and audio-only output without recreating the job', async () => {
    const { provider, fetch } = fixture();
    const responses = [
      new Response(mp4, { status: 206 }),
      new Response(mp4, { headers: { 'Content-Range': 'bytes 0-78/100' } }),
      new Response(mp4, { headers: { 'Content-Length': String(mp4.length + 1) } }),
      new Response(Buffer.from('00000018667479706d703432', 'hex')),
      new Response(mp4.subarray(0, -1)),
      new Response(Buffer.concat([fileType, movie('vide'), box('mdat', Buffer.alloc(0))])),
      new Response(Buffer.concat([fileType, movie('soun'), mediaData])),
      new Response(Buffer.concat([fileType, mediaData])),
      new Response(Buffer.concat([mp4, Buffer.from('000000016d646174', 'hex')])),
    ];

    for (const response of responses) {
      fetch.onCall(fetch.callCount).resolves(Response.json(job));
      fetch.onCall(fetch.callCount + 1).resolves(response);
      await assert.rejects(provider.generateVideo({ prompt: 'Hi' }), {
        code: 'video_invalid_output', status: 502, uncertain: true,
      });
    }

    sinon.assert.callCount(fetch, responses.length * 2);
    assert.equal(fetch.args.filter(([, init]) => init?.method === 'POST').length, responses.length);
  });

  it('accepts a complete video with extended-size boxes and metadata after the media data', async () => {
    const { provider, fetch } = fixture();
    const bytes = Buffer.concat([fileType, box('mdat', Buffer.from([1]), true), movie('vide')]);
    fetch.onFirstCall().resolves(Response.json(job));
    fetch.onSecondCall().resolves(new Response(bytes, { headers: { 'Content-Length': String(bytes.length) } }));

    assert.deepEqual(await provider.generateVideo({ prompt: 'Hi' }), bytes);
  });

  it('distinguishes cancellation before and after submitting a job', async () => {
    const { provider, fetch } = fixture();
    const controller = new AbortController();
    await assert.rejects(provider.generateVideo({ prompt: 'Hi', abortSignal: AbortSignal.abort() }), {
      code: 'video_cancelled', uncertain: false,
    });
    sinon.assert.notCalled(fetch);

    fetch.callsFake(async () => {
      controller.abort();
      return Response.json(job);
    });

    await assert.rejects(provider.generateVideo({ prompt: 'Hi', abortSignal: controller.signal }), {
      code: 'video_cancelled', uncertain: true,
    });
    sinon.assert.calledOnce(fetch);
  });
});
