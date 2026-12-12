import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MediaClient } from '../src/clients/MediaClient';
import { RunsClient } from '../src/clients/RunsClient';
import { VideosClient } from '../src/clients/VideosClient';
import { ModelsClient } from '../src/clients/ModelsClient';
import type { Transport } from '../src/transport';

test('chat catalog requests extensible input modalities and respects an explicit Accept header', async () => {
  const accepts: string[] = [];
  const inputLimits = { maxAttachments: 20, maxVideos: 10, maxInlineBytes: 25165824 };
  const videoUnderstanding = {
    allowedExecutionModes: ['client', 'server'], defaultExecutionMode: 'client',
    reviewModes: ['auto'], hostedToolStrategy: 'separate_review',
  };

  const client = new ModelsClient({
    request: async (_, init) => {
      accepts.push(new Headers(init.headers).get('accept')!);
      const model = accepts.at(-1) === 'application/json' ? { id: 'test' } : { id: 'test', inputLimits, videoUnderstanding };
      return Response.json({ models: [model], defaultModel: model.id });
    },
  } satisfies Transport);

  const expanded = await client.getModels('llm');
  const legacy = await client.getModels('llm', { headers: { accept: 'application/json' } });
  assert.deepEqual(expanded.models[0].inputLimits, inputLimits);
  assert.equal(expanded.models[0].videoUnderstanding?.hostedToolStrategy, 'separate_review');
  assert.equal(legacy.models[0].inputLimits, undefined);
  assert.equal(legacy.models[0].videoUnderstanding, undefined);

  assert.deepEqual(accepts, ['application/vnd.gaia.model-catalog+json, application/json;q=0.9', 'application/json']);
});

test('multipart video uploads and range requests keep the run content provider-neutral', async () => {
  const signal = new AbortController().signal;
  const videoUnderstanding = { execution: 'server' as const, review: 'range' as const, startSeconds: 0, endSeconds: 2.5 };
  const transport: Transport = {
    request: async (path, init) => {
      assert.equal(init.method, 'POST');
      assert.equal(init.signal, signal);
      if (path === '/media/videos') {
        assert.ok(init.body instanceof FormData);
        const file = init.body.get('video');
        assert.ok(file instanceof File);
        assert.equal(file.name, 'clip.mp4');
        assert.equal(file.type, 'video/mp4');
        assert.equal(new Headers(init.headers).has('content-type'), false);
        return Response.json({ type: 'video', id: 'gaia-clip' }, { status: 201 });
      }

      assert.equal(path, '/runs');
      const body = JSON.parse(String(init.body));
      assert.deepEqual(body.content, [{ type: 'video', mediaId: 'gaia-clip' }]);
      assert.deepEqual(body.videoUnderstanding, videoUnderstanding);
      return Response.json({ runId: 'run' }, { status: 202 });
    },
  };

  const video = new Blob(['mp4'], { type: 'video/mp4' });
  const media = await new MediaClient(transport).uploadVideo(video, 'clip.mp4', { signal });
  await new RunsClient(transport).createRun({
    conversationId: 'chat', content: [{ type: 'video', mediaId: media.id }], videoUnderstanding,
  }, { signal });
});

test('video model discovery preserves cancellation, custom headers and credentials', async () => {
  const signal = new AbortController().signal;
  const headers = { 'x-fixture-request': 'model-discovery' };
  const result = { models: [] };
  const client = new ModelsClient({
    request: async (path, init, token) => {
      assert.equal(path, '/models?type=video');
      assert.equal(init.method, 'GET');
      assert.equal(init.signal, signal);
      assert.deepEqual(init.headers, headers);
      assert.equal(token, 'fixture-token');
      return Response.json(result);
    },
  } satisfies Transport);

  assert.deepEqual(await client.getModels('video', { signal, headers, token: 'fixture-token' }), result);
});

test('video controls and canonical references are serialized with cancellation', async () => {
  const signal = new AbortController().signal;
  const params = {
    prompt: 'A marble rolls.',
    model: 'google/gemini-omni-1.1-flash',
    aspectRatio: '9:16' as const,
    resolution: '360p' as const,
    references: [{ mediaId: 'owned-image', role: 'firstFrame' as const }],
  };
  const transport = {
    request: async (path: string, options: RequestInit, token?: string) => {
      assert.equal(path, '/videos');
      assert.equal(options.signal, signal);
      assert.equal(token, 'token');
      assert.deepEqual(JSON.parse(options.body as string), params);

      return Response.json({ videos: ['/delivery'], media: [{ id: 'video' }] });
    },
  } as unknown as Transport;

  assert.deepEqual(
    await new VideosClient(transport).generateVideo(params, { signal, token: 'token' }),
    { videos: ['/delivery'], media: [{ id: 'video' }] },
  );
});

test('serializes a Vidu duration in seconds', async () => {
  const client = new VideosClient({
    request: async (_, init) => {
      assert.deepEqual(JSON.parse(init.body as string), {
        model: 'vidu/viduq3-pro', prompt: 'A sailboat.', duration: 16,
      });
      return Response.json({ videos: [], media: [] });
    },
  });

  await client.generateVideo({ model: 'vidu/viduq3-pro', prompt: 'A sailboat.', duration: 16 });
});

test('provider default omits model; uncertain outcomes are not retried', async () => {
  let calls = 0;
  const transport = {
    request: async (_path: string, options: RequestInit) => {
      calls++;

      assert.deepEqual(JSON.parse(options.body as string), { prompt: 'A marble.' });

      return Response.json(
        { error: 'Timed out', code: 'video_timeout', uncertain: true },
        { status: 504 },
      );
    },
  } as unknown as Transport;

  await assert.rejects(new VideosClient(transport).generateVideo({ prompt: 'A marble.' }), {
    code: 'video_timeout',
    status: 504,
    uncertain: true,
  });
  assert.equal(calls, 1);
});

test('sends HappyWan edit controls through the same videos endpoint', async () => {
  const params = {model: 'alibaba/happywan', prompt: 'Change the sail to red.', operation: 'edit' as const,
    resolution: '480p' as const, audio: false, duration: -1, aspectRatio: 'adaptive' as const,
    references: [{mediaId: 'owned-clip',role: 'reference' as const}]};
  const transport = { request: async (path: string, options: RequestInit) => {
    assert.equal(path, '/videos');
    assert.deepEqual(JSON.parse(String(options.body)), params);
    return Response.json({videos: [], media: []});
  }} as unknown as Transport;
  await new VideosClient(transport).generateVideo(params);
});

test('serializes FLUX render mode and extended sizing without modifying saved references', async () => {
  const params = {
    model: 'blackforestlabs/flux-3.1-video', prompt: 'Animate this illustration.',
    renderMode: 'fast', duration: -1, resolution: '1440p', aspectRatio: '2:1',
    references: [{ mediaId: 'owned-image', role: 'firstFrame' }],
  } as const;
  const request = { ...params, references: [...params.references] };
  const client = new VideosClient({
    request: async (path, init) => {
      assert.equal(path, '/videos');
      assert.deepEqual(JSON.parse(String(init.body)), request);
      return Response.json({ videos: [], media: [] });
    },
  });
  await client.generateVideo(request);
});

test('library delivery requests server notifications and preserves confirmed provider errors', async () => {
  const requests: string[] = [];
  const client = new VideosClient({
    async request(path) {
      requests.push(path);
      return Response.json({ error: 'Provider declined', code: 'video_provider_rejected', completionNotified: true }, { status: 422 });
    },
  });

  await assert.rejects(client.generateVideo({ prompt: 'Animate the lamp.' }, { delivery: 'library' }), {
    status: 422, code: 'video_provider_rejected', completionNotified: true,
  });
  assert.deepEqual(requests, ['/videos?delivery=library']);
});
