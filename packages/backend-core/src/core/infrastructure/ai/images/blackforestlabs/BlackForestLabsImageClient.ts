import { setTimeout as delay } from 'node:timers/promises';
import { imageEditSizes } from '../../../../domain/models/images/ImageEditing.js';

export const flux31 = 'flux-3.1-image';
export const flux31Capabilities = {
  outputFormats: ['jpeg', 'png'] as const,
  sizes: imageEditSizes,
  customSize: { multiple: 1, maxEdge: 11600, minPixels: 250000, maxPixels: 16822272, maxAspectRatio: 8 },
  maxOutputImages: 1,
};

export class BlackForestLabsRequestError extends Error {
  constructor(readonly reason: number | 'moderated', message: string) { super(message); }
}

/** Submit once, then poll the BFL region that accepted the request. */
export async function requestBflImage(model: string, apiKey: string, body: object, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const response = await fetch(`https://api.bfl.ai/v1/${model}`, {
    method: 'POST', redirect: 'error', signal,
    headers: { 'x-key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new BlackForestLabsRequestError(response.status, `Black Forest Labs rejected the image request (HTTP ${response.status}).`);
  }
  const task = await response.json() as { polling_url?: string };
  if (!task.polling_url) throw new Error('Black Forest Labs did not return a polling URL.');
  const url = new URL(task.polling_url);
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !/^api(?:\.[a-z0-9-]+)*\.bfl\.ai$/.test(url.hostname)) {
    throw new Error('Black Forest Labs returned an invalid polling URL.');
  }
  for (;;) {
    const poll = await fetch(url, { headers: { 'x-key': apiKey }, redirect: 'error', signal });
    if (!poll.ok) throw new Error(`Black Forest Labs polling failed (HTTP ${poll.status}).`);
    const { status, result } = await poll.json() as { status: string; result?: { sample?: string } | null };
    if (status === 'Ready' && typeof result?.sample === 'string' && result.sample) return result.sample;
    if (status === 'Request Moderated' || status === 'Content Moderated') {
      throw new BlackForestLabsRequestError('moderated', `Black Forest Labs did not return an image (status: ${status}).`);
    }
    if (!['Pending', 'Reasoning', 'Generating'].includes(status)) {
      throw new Error(`Black Forest Labs did not return an image (status: ${status}).`);
    }
    await delay(2000, undefined, { signal });
  }
}
