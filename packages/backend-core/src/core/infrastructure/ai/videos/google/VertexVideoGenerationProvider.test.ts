import { rejects } from 'node:assert/strict';
import { createRequire } from 'node:module';
import { expect } from 'chai';
import sinon from 'sinon';
import { GoogleAuth as StorageAuth } from 'google-auth-library';
import { ConfigService } from '@gaia-framework/config';
import { GoogleVideoGenerationProvider } from './GoogleVideoGenerationProvider.js';
import { VertexVeoOutput } from './VertexVeoOutput.js';
import { validateVideoOptions, VERTEX_OMNI_VIDEO_MODEL, VideoGenerationFailure } from '../../../../domain/models/videos/VideoGenerationRequest.js';

const sdkRequire = createRequire(createRequire(import.meta.url).resolve('@google/genai'));
const { GoogleAuth } = sdkRequire('google-auth-library') as typeof import('google-auth-library');
const model = 'veo-3.1-generate-001';
const operationName = 'projects/smoke/locations/us-central1/publishers/google/models/' + model + '/operations/session-1';

describe('Vertex video generation', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function provider(veoLocation = 'us-central1', omniLocation = 'global', outputBucket = '') {
    const config = sandbox.createStubInstance(ConfigService);
    const values: Record<string, string> = {
      'ai.vertex.project': 'smoke', 'ai.vertex.location': 'global',
      'ai.videos.providers.vertex.veoLocation': veoLocation,
      'ai.videos.providers.vertex.omniLocation': omniLocation,
      'ai.videos.providers.vertex.outputBucket': outputBucket,
    };
    config.getOptionalString.callsFake(path => values[String(path)]);
    config.getString.withArgs('ai.vertex.location').returns('global');
    config.getOptionalBoolean.withArgs('ai.videos.providers.vertex.enabled').returns(true);

    return new GoogleVideoGenerationProvider(config, 'vertex');
  }

  it('advertises each model in the location configured for it', () => {
    expect(provider().getModels().map(entry => entry.id)).to.deep.equal(['vertex/' + model, VERTEX_OMNI_VIDEO_MODEL]);
    expect(provider('global').getModels().map(entry => entry.id)).to.deep.equal([VERTEX_OMNI_VIDEO_MODEL]);
    expect(provider('global', 'us-central1').getModels()).to.deep.equal([]);
    expect(provider('', '').getModels().map(entry => entry.id)).to.deep.equal([VERTEX_OMNI_VIDEO_MODEL]);
    expect(() => validateVideoOptions(VERTEX_OMNI_VIDEO_MODEL, { resolution: '360p' })).not.to.throw();
    expect(() => validateVideoOptions('vertex/' + model, { resolution: '360p' })).to.throw(VideoGenerationFailure, 'Unsupported video generation options.');
  });

  it('posts and polls with ADC on the same regional endpoint, and consumes inline video', async () => {
    sandbox.stub(GoogleAuth.prototype, 'getRequestHeaders').resolves(new Headers({ authorization: 'Bearer synthetic' }));
    const clock = sandbox.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const fetch = sandbox.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(Response.json({ name: operationName, done: false }));
    fetch.onSecondCall().resolves(Response.json({
      name: operationName, done: true, response: { videos: [{ bytesBase64Encoded: 'AQI=', mimeType: 'video/mp4' }] },
    }));
    const result = provider().generateVideo({ prompt: 'A marble', model: 'vertex/' + model });

    for (let i = 0; i < 4 && fetch.callCount < 2; i++) await clock.tickAsync(10000);

    expect([...await result]).to.deep.equal([1, 2]);
    expect(fetch.callCount).to.equal(2);

    const endpoint = 'https://us-central1-aiplatform.googleapis.com/v1beta1/projects/smoke/locations/us-central1/publishers/google/models/' + model;

    expect(fetch.getCalls().map(call => String(call.args[0]))).to.deep.equal([
      endpoint + ':predictLongRunning',
      endpoint + ':fetchPredictOperation'
    ]);

    for (const call of fetch.getCalls()) {
      expect(new Headers(call.args[1]?.headers).get('authorization') === 'Bearer synthetic').to.be.true;
      expect(new Headers(call.args[1]?.headers).has('x-goog-api-key')).to.equal(false);
    }
  });

  it('rejects an operation from another project without polling or reading the output', async () => {
    sandbox.stub(GoogleAuth.prototype, 'getRequestHeaders').resolves(new Headers());
    const fetch = sandbox.stub(globalThis, 'fetch').resolves(Response.json({
      name: operationName.replace('projects/smoke', 'projects/another'), done: false,
    }));

    await rejects(
      provider().generateVideo({ prompt: 'A marble', model: 'vertex/' + model }),
      { code: 'video_provider_failed', uncertain: true }
    );

    expect(fetch.callCount).to.equal(1);
  });

  it('imports a private MP4 from the directory requested by this submission', async () => {
    sandbox.stub(GoogleAuth.prototype, 'getRequestHeaders').resolves(new Headers({ authorization: 'Bearer synthetic' }));
    if (StorageAuth !== GoogleAuth) sandbox.stub(StorageAuth.prototype, 'getRequestHeaders').resolves(new Headers({ authorization: 'Bearer synthetic' }));

    const fetch = sandbox.stub(globalThis, 'fetch');
    let outputUri = '';
    fetch.onFirstCall().callsFake(async (_url, init) => {
      outputUri = JSON.parse(String(init?.body)).parameters.storageUri + '123/sample_0.mp4';

      expect(outputUri).to.match(/^gs:\/\/private-output\/gaia\/video-output\/[\da-f-]+\/123\/sample_0\.mp4$/);

      return Response.json({ name: operationName, done: true, response: { videos: [{ gcsUri: outputUri, mimeType: 'video/mp4' }] } });
    });
    fetch.onSecondCall().resolves(new Response(Uint8Array.of(1,2,3), { headers: { 'content-type': 'video/mp4' } }));

    expect([...await provider(undefined, undefined, 'private-output').generateVideo({ prompt: 'A marble', model: 'vertex/' + model })]).to.deep.equal([1,2,3]);

    const [url, init] = fetch.secondCall.args;

    expect(String(url)).to.equal('https://storage.googleapis.com/storage/v1/b/private-output/o/' + encodeURIComponent(outputUri.slice('gs://private-output/'.length)) + '?alt=media');
    expect(new Headers(init?.headers).get('authorization') === 'Bearer synthetic').to.be.true;
    expect(init?.redirect).to.equal('error');
    expect(fetch.callCount).to.equal(2);
  });

  it('rejects other buckets, other submissions, paths and encoded traversal before credential lookup', async () => {
    const output = new VertexVeoOutput('private-output');
    const headers = sandbox.stub(StorageAuth.prototype, 'getRequestHeaders');
    const fetch = sandbox.stub(globalThis, 'fetch');

    for (const uri of [
      new VertexVeoOutput('private-output').uri + 'sample.mp4',
      output.uri.replace('private-output', 'other-bucket') + 'sample.mp4',
      output.uri + '../sample.mp4', output.uri + '%2e%2e%2fsample.mp4',
      output.uri + 'sample.mp4?generation=1', output.uri + 'sample.txt', 'https://storage.googleapis.com/private-output/sample.mp4',
    ]) {
      await rejects(output.read(uri, 32, new AbortController().signal), { code: 'video_delivery_failed' });
    }

    expect(headers.called || fetch.called).to.equal(false);
  });

  it('enforces the storage limit as private output streams, and rejects redirect/error responses', async () => {
    sandbox.stub(StorageAuth.prototype, 'getRequestHeaders').resolves(new Headers());
    const fetch = sandbox.stub(globalThis, 'fetch');
    const output = new VertexVeoOutput('private-output');

    for (const response of [
      new Response(Uint8Array.of(1, 2, 3), { headers: { 'content-type': 'video/mp4' } }),
      new Response(null, { status: 302, headers: { location: 'https://example.invalid' } }),
      new Response(null, { status: 403 }),
      new Response('<html>', { headers: { 'content-type': 'text/html' } }),
    ]) {
      fetch.resolves(response);
      await rejects(output.read(output.uri + 'sample.mp4', 2, new AbortController().signal));
    }

    expect(fetch.callCount).to.equal(4);
  });

  it('keeps a failed accepted operation uncertain and creates no replacement', async () => {
    sandbox.stub(GoogleAuth.prototype, 'getRequestHeaders').resolves(new Headers());
    const fetch = sandbox.stub(globalThis, 'fetch').resolves(Response.json({
      name: operationName, done: true, error: { code: 13, message: 'private vendor detail' },
    }));

    await rejects(provider().generateVideo({ prompt: 'A marble', model: 'vertex/' + model }), {
      code: 'video_provider_failed', uncertain: true,
    });

    expect(fetch.calledOnce).to.equal(true);
  });

  it('stops polling after cancellation without resubmitting', async () => {
    sandbox.stub(GoogleAuth.prototype, 'getRequestHeaders').resolves(new Headers());
    const abort = new AbortController();
    const fetch = sandbox.stub(globalThis, 'fetch').callsFake(async () => {
      abort.abort();
      return Response.json({ name: operationName, done: false });
    });

    await rejects(provider().generateVideo({ prompt: 'A marble', model: 'vertex/' + model, abortSignal: abort.signal }), {
      code: 'video_cancelled', uncertain: true,
    });

    expect(fetch.calledOnce).to.equal(true);
  });
});
