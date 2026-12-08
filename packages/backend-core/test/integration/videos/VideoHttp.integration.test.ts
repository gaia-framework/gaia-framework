import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { startVideoBackendFixture } from './support/VideoBackendFixture.ts';

type Fixture = Awaited<ReturnType<typeof startVideoBackendFixture>>;

function matchingObjects(value: unknown, predicate: (item: Record<string, unknown>) => boolean): Record<string, unknown>[] {
  if (value === null || typeof value !== 'object') return [];
  const item = value as Record<string, unknown>;
  return [...(predicate(item) ? [item] : []), ...Object.values(item).flatMap(child => matchingObjects(child, predicate))];
}

describe('Video HTTP, approval and saved-media integration', function() {
  this.timeout(150_000);
  let fixture: Fixture | undefined;

  before(async function() {
    try {
      await promisify(execFile)(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-version'], { timeout: 5000, windowsHide: true });
      await promisify(execFile)(process.env.FFPROBE_PATH ?? 'ffprobe', ['-version'], { timeout: 5000, windowsHide: true });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return this.skip();

      throw error;
    }

    fixture = await startVideoBackendFixture();
  });
  after(async () => fixture?.close({ preserveDirectory: true }));

  function candidate(): Fixture {
    assert(fixture);

    return fixture;
  }

  it('requires authentication and preserves video-only discovery and rejected controls', async () => {
    const { base, request } = candidate();
    const unauthorized = await fetch(`${base}/api/v1/videos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Synthetic video', model: 'google/gemini-omni-1.1-flash' }),
      signal: AbortSignal.timeout(15_000),
    });

    assert.equal(unauthorized.status, 401);

    const videos = await request('/models?type=video');

    assert.equal(videos.status, 200);
    assert(JSON.stringify(videos.value).includes('google/gemini-omni-1.1-flash'));
    assert(JSON.stringify(videos.value).includes('azure/sora-2'));
    assert(!JSON.stringify(videos.value).includes('openai/sora'));
    for (const model of ['openai/sora-2', 'openai/sora-2-pro']) {
      const retired = await request('/videos', { prompt: 'Synthetic', model });
      assert.equal(retired.status, 400);
      assert.equal(retired.value.error, 'The requested video model is not supported.');
    }
    assert(!JSON.stringify((await request('/models?type=llm')).value).includes('gemini-omni-1.1-flash'));
    assert.equal((await request('/videos', { prompt: 'Synthetic', model: 'openai/sora-2', resolution: '720p' })).status, 400);
    assert.equal((await request('/videos', {
      prompt: 'Synthetic',
      model: 'google/gemini-omni-1.1-flash',
      references: [{ mediaId: 'missing-owner-image', role: 'firstFrame' }]
    })).status, 404);
    const unsupportedDuration = await request('/videos', {
      prompt: 'Synthetic', model: 'google/gemini-omni-1.1-flash', duration: 5,
    });
    assert.equal(unsupportedDuration.status, 400);
    assert.equal(unsupportedDuration.value.code, 'invalid_video_options');
    assert.equal((await request('/fixture/video-stats')).value.calls, 0);
  });

  it('allows four overlapping same-owner requests and stores the exact validated MP4', async () => {
    const { request } = candidate();
    const results = await Promise.all(Array.from({ length: 4 }, () => request('/videos', {
      prompt: 'Synthetic orange fixture; no provider generation.',
      model: 'google/gemini-omni-1.1-flash',
      aspectRatio: '16:9',
      resolution: '720p',
    })));

    for (const result of results) {
      assert.equal(result.status, 200);
      assert(Array.isArray(result.value.media) && result.value.media.length === 1);
      assert(Array.isArray(result.value.videos) && result.value.videos.length === 1);
      await verifyDelivery((result.value.media[0] as { id: string }).id);
    }

    const stats = (await request('/fixture/video-stats')).value;

    assert.equal(stats.calls, 4);
    assert.equal(stats.peak, 4);
    assert.equal(stats.active, 0);
    assert.equal(stats.userCount, 1);
  });

  it('executes the real approval coordinator with owned first/last frame references once', async () => {
    const png = await sharp({ create: { width: 1280, height: 720, channels: 3, background: 'orange' } }).png().toBuffer();
    const seeded = await run('video-fixture/seed', [
      { type: 'text', text: 'Synthetic source image.' },
      { type: 'image', url: `data:image/png;base64,${png.toString('base64')}` },
    ]);
    const images = matchingObjects(seeded.history, item => item.type === 'image' && typeof item.mediaId === 'string');

    assert(images.length > 0);

    const body = {
      prompt: 'Synthetic owned frames',
      model: 'google/gemini-omni-1.1-flash',
      aspectRatio: '16:9',
      resolution: '720p',
      references: [
        { mediaId: images[0].mediaId, role: 'firstFrame' }, { mediaId: images[0].mediaId, role: 'lastFrame' },
      ]
    };
    const completed = await run('video-fixture/tool', [{ type: 'text', text: JSON.stringify(body) }], [{ name: 'videoGeneration' }]);

    assert.equal(completed.status, 'completed');
    assert.equal(completed.approvals, 1);
    const outputs = matchingObjects(completed.history, item => item.type === 'video' && typeof item.mediaId === 'string');

    assert(outputs.length > 0);
    await verifyDelivery(String(outputs[0].mediaId));
    assert.equal((await candidate().request('/fixture/video-stats')).value.calls, 5);
  });

  it('delivers the current attachment as the default first frame across approval, then starts the next video without it', async () => {
    const { request } = candidate();
    const png = await sharp({ create: { width: 1280, height: 720, channels: 3, background: 'blue' } }).png().toBuffer();
    const tools = [{ name: 'videoGeneration' }];
    const prompt = { type: 'text', text: JSON.stringify({ prompt: 'Animate this image.' }) };
    const initial = await request('/fixture/video-stats');
    const attached = await run('video-fixture/tool', [
      prompt, { type: 'image', url: `data:image/png;base64,${png.toString('base64')}` },
    ], tools);

    assert.equal(attached.approvals, 1);
    assert.equal(attached.status, 'completed');
    const first = (await request('/fixture/video-stats')).value;
    assert.equal(first.calls, Number(initial.value.calls) + 1);
    assert.deepEqual(first.lastReferences, [{ role: 'firstFrame', sha256: createHash('sha256').update(png).digest('hex') }]);

    const next = await run('video-fixture/tool', [
      { type: 'text', text: JSON.stringify({ prompt: 'Generate an unrelated clip.' }) },
    ], tools, attached.conversationId);
    assert.equal(next.approvals, 1);
    assert.equal(next.status, 'completed');
    const second = (await request('/fixture/video-stats')).value;
    assert.equal(second.calls, Number(first.calls) + 1);
    assert.deepEqual(second.lastReferences, []);
  });

  for (const model of ['video-fixture/video', 'video-fixture/failure']) {
    it(`preserves completed media and delivery when ${model.endsWith('failure') ? 'continuation fails' : 'the Run completes'}`, async () => {
      const result = await run(model, [{ type: 'text', text: 'Show the synthetic video fixture.' }]);

      assert.equal(result.status, model.endsWith('failure') ? 'failed' : 'completed');
      const outputs = matchingObjects(result.history, item => item.type === 'video' && typeof item.mediaId === 'string');

      assert(outputs.length > 0);

      for (const id of new Set(outputs.map(item => String(item.mediaId)))) {
        assert.equal((await candidate().request(`/media/${id}/library`, undefined, 'PUT')).status, 200);
        await verifyDelivery(id);
      }
    });
  }

  async function run(model: string, content: unknown[], tools: unknown[] = [], conversationId?: string) {
    const { request } = candidate();
    if (!conversationId) {
      const conversation = await request('/conversations', { title: 'Video integration', model });
      assert.equal(conversation.status, 200);
      assert.equal(typeof conversation.value.id, 'string');
      conversationId = String(conversation.value.id);
    }
    const started = await request('/runs', { conversationId, model, content, tools, providerStreamingEnabled: true });

    assert.equal(started.status, 202);
    const runId = String(started.value.runId);
    const approvals = new Set<string>();
    const deadline = Date.now() + 45_000;

    while (Date.now() < deadline) {
      const snapshot = await request(`/runs/${runId}`);

      if (snapshot.value.statusDetail === 'waiting_for_approval') {
        const recovery = await request(`/runs/${runId}/recovery`);
        const approval = recovery.value.pendingApproval as { approvalRequestId: string } | undefined;
        // An accepted approval and its Run snapshot can briefly describe different phases.
        // Poll through that transition without submitting the same approval twice.
        if (approval?.approvalRequestId && !approvals.has(approval.approvalRequestId)) {
          approvals.add(approval.approvalRequestId);
          assert.equal((await request(`/runs/${runId}/approvals/${approval.approvalRequestId}/approve`, {})).status, 202);
        }
      }

      if (['completed', 'failed', 'cancelled'].includes(String(snapshot.value.status))) {
        const history = await request(`/conversations/${conversationId}/messages?includeIntermediate=true`);

        assert.equal(history.status, 200);

        return { conversationId, status: snapshot.value.status, history: history.value, approvals: approvals.size };
      }

      await delay(100);
    }

    await request(`/runs/${runId}/cancel`, {});

    throw new Error('Synthetic Run timed out; no automatic retry');
  }

  async function verifyDelivery(id: string): Promise<void> {
    const { request, base, videoBytes } = candidate();
    const item = await request(`/media/${id}`);

    assert.equal(item.status, 200);
    assert.equal(typeof item.value.signedUrl, 'string');
    const url = new URL(String(item.value.signedUrl));

    assert.equal(url.origin, base);
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /video\/mp4/);
    const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

    assert.equal(hash(Buffer.from(await response.arrayBuffer())), hash(videoBytes));

    url.searchParams.set('download', '1');
    const download = await fetch(url, { signal: AbortSignal.timeout(15_000) });

    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-disposition') ?? '', /attachment;.*\.mp4/i);
    assert.equal(hash(Buffer.from(await download.arrayBuffer())), hash(videoBytes));

    const range = await fetch(String(item.value.signedUrl), { headers: { Range: 'bytes=0-1023' }, signal: AbortSignal.timeout(15_000) });

    assert.equal(range.status, 206);
    assert.equal((await range.arrayBuffer()).byteLength, 1024);
  }
});
