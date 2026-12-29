import { expect } from 'chai';
import {
  buildOmniRequest,
  decodeOmniVideo,
  extractOmniVideo,
  readBoundedResponse,
  validateOmniDeliveryUrl,
  OMNI_JSON_LIMIT,
  OMNI_INLINE_JSON_LIMIT,
  OMNI_VIDEO_LIMIT,
  omniOutputByteLimit,
} from './OmniVideoProtocol.js';
import {
  normalizeVideoModel,
  OMNI_VIDEO_MODEL,
  validateVideoOptions,
  VideoGenerationFailure,
} from '../../../../../domain/models/videos/VideoGenerationRequest.js';
import { GoogleVideoGenerationProvider } from '../GoogleVideoGenerationProvider.js';
import { ConfigService } from '@gaia-framework/config';
import sinon from 'sinon';
import { normalizeOmniFailure } from './OmniVideoFailure.js';
import { rejects } from 'node:assert/strict';

describe('Omni video protocol', () => {

  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  it('caps accepted output at the storage limit, up to the provider ceiling by default', () => {
    expect(omniOutputByteLimit()).to.equal(OMNI_VIDEO_LIMIT);
    expect(omniOutputByteLimit(1024)).to.equal(1024);
    expect(omniOutputByteLimit(128 * 1024 * 1024)).to.equal(OMNI_VIDEO_LIMIT);
    for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => omniOutputByteLimit(invalid)).to.throw(VideoGenerationFailure);
    }
  });

  it('enforces the configured storage ceiling on inline decoding', () => {
    const data = Buffer.from('fixture').toString('base64');
    expect(Buffer.from(decodeOmniVideo(data, 7)).toString()).to.equal('fixture');
    expect(() => decodeOmniVideo(data, 6)).to.throw(VideoGenerationFailure);
  });

  it('normalizes failures without returning provider text or request content', () => {
    for (const [status, message, code] of [
      [403, 'private prompt', 'video_access_denied'],
      [429, 'private transcript', 'video_quota'],
      [400, 'model is not supported: private prompt', 'video_model_unavailable'],
      [400, 'invalid resolution: private prompt', 'video_provider_options_rejected'],
      [400, 'safety blocked: private prompt', 'video_moderation'],
    ] as const) {
      const failure = normalizeOmniFailure({ status, message });

      expect(failure.code).to.equal(code);
      expect(failure.message).not.to.include('private');
    }

    expect(normalizeOmniFailure({}, true)).to.include({ code: 'video_timeout', uncertain: true });
  });

  it('preserves our classified response-bound failures through SDK causes with bounded traversal', () => {
    const expected = new VideoGenerationFailure(
      'video_invalid_output',
      502,
      'Invalid output',
      true,
    );
    const wrapped = new Error('Private SDK text', {
      cause: new Error('Private transport text', { cause: expected }),
    });

    expect(normalizeOmniFailure(wrapped)).to.equal(expected);

    const cyclic = new Error('Private SDK text');
    cyclic.cause = cyclic;

    expect(normalizeOmniFailure(cyclic)).to.include({
      code: 'video_provider_failed',
      uncertain: true,
    });
    expect(normalizeOmniFailure(cyclic).message).not.to.include('Private');
  });

  it('publishes stable video-only capabilities without changing the Veo catalog default', () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    const provider = new GoogleVideoGenerationProvider(config);

    expect(provider.getModels()[0].id).to.equal('google/veo-3.0-generate-preview');
    expect(provider.getModels()[1]).to.include({ id: OMNI_VIDEO_MODEL, type: 'video' });
    expect(provider.getModels()[1].capabilities).to.include({
      videoEditing: false,
      durationControl: false,
    });
    expect(normalizeVideoModel('gemini-omni-1.1-flash')).to.equal(OMNI_VIDEO_MODEL);
  });

  it('hides Omni and rejects direct qualified/native calls when Google video is disabled', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(false);
    config.getString.returns('fixture-key-shared-with-other-google-features');
    const provider = new GoogleVideoGenerationProvider(config);

    expect(provider.getModels().map((model) => model.id)).to.deep.equal([
      'google/veo-3.0-generate-preview',
    ]);

    for (const model of [OMNI_VIDEO_MODEL, 'gemini-omni-1.1-flash']) {
      await rejects(
        provider.generateVideo({ prompt: 'Synthetic fixture', userId: 'owner', model }),
        {
          code: 'video_provider_disabled',
          status: 503,
          uncertain: false,
        },
      );
    }
  });

  it('uses synchronous nonstored inline generation with default controls', () => {
    expect(buildOmniRequest({ prompt: 'A cat' })).to.deep.equal({
      model: 'gemini-omni-1.1-flash',
      input: 'A cat',
      background: false,
      store: false,
      stream: false,
      response_format: {
        type: 'video',
        aspect_ratio: '16:9',
        resolution: '720p',
        delivery: 'inline',
      },
    });
  });

  it('binds ordered first/last frames and subject references without delivery URLs', () => {
    const request = buildOmniRequest({
      prompt: 'A cat walks.',
      references: ['firstFrame', 'reference', 'lastFrame'].map((role, i) => ({
        role: role as 'firstFrame',
        mediaId: `image-${i}`,
        bytes: new Uint8Array([i]),
        mimeType: 'image/png',
      })),
    });

    expect(request.input).to.be.an('array');
    expect((request.input as Array<{ text?: string }>)[3].text).to.equal(
      '[# Sources <FIRST_FRAME>@Image1 <LAST_FRAME>@Image3] [# References <IMAGE_REF_0>@Image2]\nA cat walks.',
    );
  });

  it('requires completed, exact-model, single MP4 output', () => {
    const good = {
      status: 'completed',
      model: 'gemini-omni-1.1-flash',
      steps: [
        {
          type: 'model_output',
          content: [
            { type: 'video', mime_type: 'video/mp4', uri: 'https://storage.googleapis.com/video' },
          ],
        },
      ],
    };

    expect(extractOmniVideo(good)).to.deep.equal({ uri: 'https://storage.googleapis.com/video' });

    for (const invalid of [
      { ...good, status: 'in_progress' },
      { ...good, model: 'other' },
      { ...good, steps: [] },
      { ...good, steps: [good.steps[0], good.steps[0]] },
    ]) {
      expect(() => extractOmniVideo(invalid)).to.throw(VideoGenerationFailure, 'invalid output');
    }

    expect(() => decodeOmniVideo('invalid!')).to.throw(VideoGenerationFailure, 'invalid output');
    expect([...decodeOmniVideo('AQID')]).to.deep.equal([1, 2, 3]);
  });

  it('rejects untrusted, insecure and credential-bearing delivery destinations', () => {
    for (const uri of [
      'http://storage.googleapis.com/a',
      'https://evil.test/a',
      'https://user@storage.googleapis.com/a',
      'https://generativelanguage.googleapis.com.evil.test/a',
      'https://storage.googleapis.com:8443/a',
    ]) {
      expect(() => validateOmniDeliveryUrl(uri)).to.throw(
        VideoGenerationFailure,
        'invalid delivery',
      );
    }

    expect(validateOmniDeliveryUrl('https://storage.googleapis.com/a').hostname).to.equal(
      'storage.googleapis.com',
    );
  });

  it('bounds declared and chunked response bytes', async () => {
    expect([...(await readBoundedResponse(new Response(new Uint8Array([1, 2])), 2))]).to.deep.equal(
      [1, 2],
    );

    for (const response of [
      new Response('large', { headers: { 'Content-Length': '10' } }),
      new Response('large'),
    ]) {
      let rejected = false;

      try {
        await readBoundedResponse(response, 2);
      } catch {
        rejected = true;
      }

      expect(rejected).to.equal(true);
    }
  });

  it('allows bounded base64 delivery above eight MiB while retaining the decoded ceiling', async () => {
    const bytes = Buffer.alloc(7 * 1024 * 1024, 1);
    const body = JSON.stringify({
      status: 'completed',
      model: 'gemini-omni-1.1-flash',
      output_video: { mime_type: 'video/mp4', data: bytes.toString('base64') },
    });

    expect(Buffer.byteLength(body)).to.be.greaterThan(OMNI_JSON_LIMIT);
    expect(OMNI_INLINE_JSON_LIMIT).to.equal(Math.ceil(OMNI_VIDEO_LIMIT / 3) * 4 + OMNI_JSON_LIMIT);

    const encoded = await readBoundedResponse(new Response(body), OMNI_INLINE_JSON_LIMIT);
    const video = extractOmniVideo(JSON.parse(Buffer.from(encoded).toString('utf8')));

    expect(Buffer.from(decodeOmniVideo(video.data!)).equals(bytes)).to.equal(true);
    await rejects(
      readBoundedResponse(
        new Response('small', {
          headers: { 'Content-Length': String(OMNI_INLINE_JSON_LIMIT + 1) },
        }),
        OMNI_INLINE_JSON_LIMIT,
      ),
      { code: 'video_invalid_output' },
    );
  });

  it('accepts exactly 64 MiB decoded data and rejects one byte over despite equal encoded lengths', function () {
    this.timeout(10_000);
    const prefix = 'A'.repeat(Math.ceil(OMNI_VIDEO_LIMIT / 3) * 4 - 4);

    expect(decodeOmniVideo(`${prefix}AA==`)).to.have.lengthOf(OMNI_VIDEO_LIMIT);
    expect(() => decodeOmniVideo(`${prefix}AAA=`)).to.throw(
      VideoGenerationFailure,
      'invalid output',
    );
  }).timeout(10_000); // Two full-size inputs are validated under CI coverage.

  it('rejects unsupported controls, excess references and invalid frame roles before creation', () => {
    expect(() => validateVideoOptions('azure/sora-2', { resolution: '720p' })).to.throw(
      VideoGenerationFailure,
      'Unsupported video generation options',
    );
    expect(() =>
      validateVideoOptions(OMNI_VIDEO_MODEL, { references: [{ mediaId: 'a', role: 'lastFrame' }] }),
    ).to.throw(VideoGenerationFailure, 'Unsupported video generation options');
    expect(() =>
      validateVideoOptions(OMNI_VIDEO_MODEL, {
        references: Array.from({ length: 5 }, (_, i) => ({
          mediaId: String(i),
          role: 'reference',
        })),
      }),
    ).to.throw(VideoGenerationFailure, 'Unsupported video generation options');
    expect(() =>
      validateVideoOptions(OMNI_VIDEO_MODEL, {
        references: [
          { mediaId: 'same', role: 'firstFrame' },
          { mediaId: 'same', role: 'lastFrame' },
        ],
      }),
    ).not.to.throw();
  });
});
