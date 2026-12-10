import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { VideoGenerationFailure } from '../../../../domain/models/videos/VideoGenerationRequest.js';

const endpoint = 'https://api.bfl.ai/v1/flux-3.1-video';
const receipt = z.object({ polling_url: z.url() });
const pollResult = z.object({ status: z.string(), result: z.object({ sample: z.url() }).nullish() });

export async function submitFluxVideo(body: object, key: string, signal: AbortSignal) {
  const response = await fetch(endpoint, {
    method: 'POST', redirect: 'error', signal,
    headers: { 'x-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 402) {
      throw new VideoGenerationFailure('video_provider_rejected', 402, 'Black Forest Labs reported insufficient credits.');
    }
    if (response.status === 429) {
      throw new VideoGenerationFailure(
        'video_provider_rejected',
        429,
        'Black Forest Labs is limiting new video requests. Wait for any active renders to finish, then try again in a moment.',
      );
    }
    throw Object.assign(new Error('Black Forest Labs rejected the video request.'), { status: response.status });
  }

  const url = new URL(receipt.parse(await response.json()).polling_url);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/^api(?:\.[a-z0-9-]+)*\.bfl\.ai$/.test(url.hostname)) {
    throw new Error('Black Forest Labs returned an invalid polling URL.');
  }
  return url;
}

export async function waitForFluxVideo(url: URL, key: string, signal: AbortSignal) {
  for (;;) {
    const response = await fetch(url, { headers: { 'x-key': key }, signal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status !== 429 && response.status < 500) {
        throw new Error('Could not check the Black Forest Labs video task.');
      }
    } else {
      const task = pollResult.parse(await response.json());
      if (task.status === 'Ready' && task.result?.sample) return task.result.sample;
      if (['Request Moderated', 'Content Moderated'].includes(task.status)) {
        throw new VideoGenerationFailure('video_provider_failed', 422, 'Black Forest Labs declined the video under its moderation policy.', true);
      }
      if (!['Pending', 'Generating', 'Reasoning'].includes(task.status)) {
        throw new Error('Black Forest Labs did not complete the video.');
      }
    }
    await delay(3000, undefined, { signal });
  }
}
