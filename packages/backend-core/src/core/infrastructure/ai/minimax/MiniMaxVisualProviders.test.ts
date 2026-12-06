import 'reflect-metadata';
import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import sharp from 'sharp';
import sinon from 'sinon';
import {
  MiniMaxImageEditingProvider,
  MiniMaxImageGenerationProvider,
} from '../images/minimax/MiniMaxImageProviders.js';
import { MiniMaxVideoGenerationProvider } from '../videos/minimax/MiniMaxVideoGenerationProvider.js';
import { validateVideoOptions } from '../../../domain/models/videos/VideoGenerationRequest.js';

describe('MiniMax visual providers', () => {
  const sandbox = sinon.createSandbox();
  const imageId = 'minimax/MiniMax-H3-Image';
  const videoId = 'minimax/MiniMax-H3';
  const fixture = () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    for (const surface of ['images', 'videos']) {
      config.getOptionalString
        .withArgs(`ai.${surface}.providers.minimax.apiKey`)
        .returns('synthetic');
      config.getOptionalString
        .withArgs(`ai.${surface}.providers.minimax.apiUrl`)
        .returns('https://example.test/proxy/v1/');
    }
    const download = sandbox.stub();
    const media = { fetch: download };
    return {
      config,
      download,
      upstream: sandbox.stub(globalThis, 'fetch'),
      images: new MiniMaxImageGenerationProvider(config, media),
      edits: new MiniMaxImageEditingProvider(config, media),
      videos: new MiniMaxVideoGenerationProvider(config, media),
    };
  };
  const image = (width = 256, height = 256) =>
    sharp({ create: { width, height, channels: 3, background: '#977' } })
      .png()
      .toBuffer();
  afterEach(() => sandbox.restore());

  it('gates image and video catalogs independently and requires a key', () => {
    const { config, images, edits, videos } = fixture();
    assert.equal(images.getModels().length, 2);
    assert.equal(edits.getModels().length, 2);
    assert.equal(videos.getModels().length, 3);
    config.getOptionalBoolean.withArgs('ai.images.providers.minimax.enabled').returns(false);
    assert.deepEqual(images.getModels(), []);
    assert.deepEqual(edits.getModels(), []);
    assert.equal(videos.getModels().length, 3);
    config.getOptionalString.withArgs('ai.videos.providers.minimax.apiKey').returns(' ');
    assert.deepEqual(videos.getModels(), []);
  });

  it('submits one ordered image edit with output controls and downloads without credentials', async () => {
    const { upstream, download, edits } = fixture();
    const data = await image();
    const expected = await image(1024, 768);
    const url = 'https://cdn.example.test/synthetic.png';
    upstream.resolves(Response.json({ data: [{ url }] }));
    download.resolves({ buffer: expected, mimeType: 'image/png' });
    const result = await edits.editImages({
      prompt: 'Draw a circle',
      model: imageId,
      images: [{ data, mimeType: 'image/png' }],
      size: '1024x768',
      numberOfImages: 1,
      outputFormat: 'png',
      abortSignal: new AbortController().signal,
    });
    assert.deepEqual(result, [{ data: expected, mimeType: 'image/png' }]);
    sinon.assert.calledOnce(upstream);
    const [requestUrl, options] = upstream.firstCall.args;
    assert.equal(String(requestUrl), 'https://example.test/proxy/v1/images/edits');
    assert.equal(options?.redirect, 'error');
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer synthetic');
    assert.deepEqual(JSON.parse(String(options?.body)), {
      model: 'MiniMax-H3-Image',
      prompt: 'Draw a circle',
      size: '1024x768',
      n: 1,
      output_format: 'png',
      response_format: 'url',
      images: [{ image_url: 'data:image/png;base64,' + data.toString('base64') }],
    });
    assert.equal(download.firstCall.args[0], url);
    assert.equal(download.firstCall.args[1].headers, undefined);
  });

  it('rejects invalid references, counts and sizes before issuing a paid request', async () => {
    const { upstream, images, edits } = fixture();
    const data = await image();
    await assert.rejects(images.generateImages({ prompt: 'image', size: '128x128' }));
    await assert.rejects(images.generateImages({ prompt: 'image', numberOfImages: 0 }));
    await assert.rejects(images.generateImages({ prompt: 'image', outputFormat: 'gif' }));
    const source = { data, mimeType: 'image/png' };
    const edit = {
      model: imageId,
      prompt: 'edit',
      size: 'auto' as const,
      numberOfImages: 1,
      images: [source],
      abortSignal: new AbortController().signal,
    };
    await assert.rejects(edits.editImages({ ...edit, mask: source }));
    await assert.rejects(edits.editImages({ ...edit, images: [{ data, mimeType: 'image/jpeg' }] }));
    sinon.assert.notCalled(upstream);
  });

  it('rejects unsafe or unversioned API bases before dispatch', () => {
    const { config, videos, upstream } = fixture();
    for (const url of [
      'https://api.example/',
      'http://api.example/v1',
      'https://secret@api.example/v1',
      'https://api.example/v1?',
    ]) {
      config.getOptionalString.withArgs('ai.videos.providers.minimax.apiUrl').returns(url);
      assert.throws(() => videos.getModels(), /HTTPS API base ending in \/v1/);
    }
    sinon.assert.notCalled(upstream);
  });

  it('returns explicit URLs after verifying image bytes and the requested dimensions', async () => {
    const { upstream, images, download } = fixture();
    const url = 'https://cdn.example.test/verified.png';
    upstream.callsFake(async () => Response.json({ data: [{ url }] }));
    download.resolves({ buffer: await image(), mimeType: 'image/png' });

    assert.deepEqual(await images.generateImages({ prompt: 'square', responseFormat: 'url' }), [
      url,
    ]);
    await assert.rejects(
      images.generateImages({ prompt: 'square', size: '1024x1024', responseFormat: 'url' }),
      {
        category: 'image_edit_invalid_output',
      },
    );
    sinon.assert.calledTwice(upstream);
  });

  it('rejects partial batches and oversized metadata without downloading or resubmitting', async () => {
    const { upstream, images, download } = fixture();
    upstream
      .onFirstCall()
      .resolves(
        Response.json({ data: [{ url: 'https://cdn.test/a' }, { error: { code: '400' } }] }),
      );
    upstream.onSecondCall().resolves(new Response(' '.repeat(300_000)));
    const cancel = sandbox.spy();
    const body = new ReadableStream({ cancel });
    upstream
      .onThirdCall()
      .resolves(new Response(body, { headers: { 'Content-Length': '300000' } }));

    await assert.rejects(images.generateImages({ prompt: 'generate', numberOfImages: 2 }));
    await assert.rejects(images.generateImages({ prompt: 'generate' }));
    await assert.rejects(images.generateImages({ prompt: 'generate' }));
    sinon.assert.calledOnce(cancel);
    sinon.assert.calledThrice(upstream);
    sinon.assert.notCalled(download);
  });

  it('returns inline data by default and rejects an unexpected Base64-only upstream response', async () => {
    const { upstream, images, download } = fixture();
    const png = await image();
    const encoded = png.toString('base64');
    upstream
      .onFirstCall()
      .resolves(Response.json({ data: [{ url: 'https://cdn.test/test.png' }] }));
    upstream.onSecondCall().resolves(Response.json({ data: [{ b64_json: encoded }] }));
    download.resolves({ buffer: png, mimeType: 'image/png' });

    assert.deepEqual(await images.generateImages({ prompt: 'square' }), [
      'data:image/png;base64,' + encoded,
    ]);
    await assert.rejects(images.generateImages({ prompt: 'square' }), {
      category: 'image_edit_invalid_output',
    });
    assert.equal(JSON.parse(String(upstream.secondCall.args[1]?.body)).response_format, 'url');
    sinon.assert.calledOnce(download);
    sinon.assert.calledTwice(upstream);
  });

  it('propagates quota errors carried inside HTTP success responses', async () => {
    const { upstream, images, edits, videos, download } = fixture();
    upstream.callsFake(async () =>
      Response.json({ base_resp: { status_code: 1008, status_msg: 'insufficient balance' } }),
    );

    await assert.rejects(images.generateImages({ prompt: 'draw' }), {
      code: 'provider_request_rejected',
      statusCode: 402,
      retryable: false,
    });
    await assert.rejects(
      edits.editImages({
        model: imageId,
        prompt: 'recolor',
        size: 'auto',
        numberOfImages: 1,
        images: [{ data: await image(), mimeType: 'image/png' }],
        abortSignal: new AbortController().signal,
      }),
      {
        code: 'image_edit_provider_rejected',
        statusCode: 402,
      },
    );

    await assert.rejects(videos.generateVideo({ prompt: 'test' }), {
      status: 402,
      uncertain: false,
    });
    sinon.assert.calledThrice(upstream);
    sinon.assert.notCalled(download);
  });

  it('submits, polls the original H3 job and returns a separately downloaded MP4', async () => {
    const { upstream, videos, download } = fixture();
    const data = await image();
    const buffer = Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]);
    upstream.onFirstCall().resolves(Response.json({ task_id: 'example-1' }));
    upstream.onSecondCall().resolves(
      Response.json({
        task: {
          id: 'example-1',
          status: 'succeeded',
          content: { url: 'https://cdn.test/video' },
        },
      }),
    );
    download.resolves({ buffer, mimeType: 'video/mp4' });
    assert.deepEqual(
      await videos.generateVideo({
        model: videoId,
        prompt: 'animate',
        references: [{ mediaId: 'source', role: 'firstFrame', bytes: data, mimeType: 'image/png' }],
      }),
      buffer,
    );
    const [url, init] = upstream.firstCall.args;
    assert.equal(String(url), 'https://example.test/proxy/v2/video_generation');
    assert.equal(init?.redirect, 'error');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.ratio, 'adaptive');
    assert.equal(body.resolution, '768P');
    assert.equal(body.content[1].role, 'first_frame');
    assert.equal(body.content[1].image_url.url, 'data:image/png;base64,' + data.toString('base64'));
    assert.equal(
      String(upstream.secondCall.args[0]),
      'https://example.test/proxy/v2/query/video_generation/example-1',
    );
    assert.equal(download.firstCall.args[1].headers, undefined);
  });

  it('applies H3 reference, frame and fixed-resolution constraints before dispatch', () => {
    const reference = { mediaId: 'image', role: 'reference' } as const;
    const first = { mediaId: 'start', role: 'firstFrame' } as const;
    assert.doesNotThrow(() =>
      validateVideoOptions(videoId, { references: [reference], aspectRatio: '9:16' }),
    );
    assert.throws(() => validateVideoOptions(videoId, { resolution: '720p' }));
    assert.throws(() =>
      validateVideoOptions(videoId, { references: [first], aspectRatio: '16:9' }),
    );
    assert.throws(() => validateVideoOptions(videoId, { references: [first, reference] }));
  });

  it('uses adaptive proportions for a reference and preserves an explicit output ratio', async () => {
    const { videos, upstream } = fixture();
    const references = [
      {
        mediaId: 'palette',
        role: 'reference' as const,
        bytes: await image(),
        mimeType: 'image/png',
      },
    ];
    upstream.callsFake(async () => new Response(null, { status: 402 }));

    await assert.rejects(videos.generateVideo({ prompt: 'Use this palette', references }));
    await assert.rejects(
      videos.generateVideo({ prompt: 'A portrait', references, aspectRatio: '9:16' }),
    );
    await assert.rejects(videos.generateVideo({ prompt: 'A landscape' }));

    const bodies = upstream.getCalls().map(call => JSON.parse(String(call.args[1]?.body)));
    assert.deepEqual(
      bodies.map(body => body.ratio),
      ['adaptive', '9:16', '16:9'],
    );
    assert.equal(bodies[0].content[1].role, 'reference_image');
  });

  it('stops before submission or while polling without retrying or deleting the remote job', async () => {
    const { upstream, videos, download } = fixture();
    await assert.rejects(
      videos.generateVideo({
        prompt: 'test',
        abortSignal: AbortSignal.abort(),
        references: [
          { mediaId: 'unread', role: 'firstFrame', mimeType: 'image/png', bytes: Buffer.alloc(0) },
        ],
      }),
      { code: 'video_cancelled', uncertain: false },
    );
    sinon.assert.notCalled(upstream);
    const controller = new AbortController();
    upstream.onFirstCall().resolves(Response.json({ task_id: 'paid' }));
    upstream.onSecondCall().callsFake(async () => {
      controller.abort();
      return Response.json({ task: { id: 'paid', status: 'running' } });
    });
    await assert.rejects(videos.generateVideo({ prompt: 'test', abortSignal: controller.signal }), {
      code: 'video_cancelled',
      uncertain: true,
    });
    assert.deepEqual(
      upstream.getCalls().map(call => call.args[1]?.method),
      ['POST', 'GET'],
    );
    sinon.assert.notCalled(download);
  });

  it('reports definite rejection and rejects mismatched task identity', async () => {
    const { upstream, videos, download } = fixture();
    upstream.onFirstCall().resolves(new Response(null, { status: 402 }));
    await assert.rejects(videos.generateVideo({ prompt: 'test' }), {
      status: 402,
      uncertain: false,
    });
    upstream.onSecondCall().resolves(Response.json({ task_id: 'paid' }));
    upstream.onThirdCall().resolves(
      Response.json({
        task: { id: 'wrong', status: 'succeeded', content: { url: 'https://cdn.test/video' } },
      }),
    );
    await assert.rejects(videos.generateVideo({ prompt: 'test' }), { uncertain: true });
    sinon.assert.calledThrice(upstream);
    sinon.assert.notCalled(download);
  });
});
