import { mediaStage } from '../../../../../shared/utils/diagnostics/MediaStages.js';
import timers from 'node:timers/promises';
import { z } from 'zod';
import { VideoGenerationFailure } from '../../../../domain/models/videos/VideoGenerationRequest.js';
import { trimTrailingSlashes } from '../../../../../shared/utils/trimSlashes.js';
import { videoCreationFailure, videoProviderRequest } from '../VideoProviderRequest.js';
import { hasCompleteMetaVideo } from './MetaVideoOutput.js';

const videoJob = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/),
  status: z.enum(['queued', 'in_progress', 'completed', 'failed']),
  error: z.object({ code: z.string() }).nullish(),
});
type VideoJob = z.infer<typeof videoJob>;

const errorBody = z.object({ error: z.object({ code: z.string() }) });
const metadataLimit = 256 * 1024;
const outputLimit = 128 * 1024 ** 2;
const pollInterval = 15_000;

async function boundedBody(response: Response, limit: number): Promise<Buffer> {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('Missing or oversized Muse Video response.');
  }

  const chunks: Uint8Array[] = [];
  let length = 0;

  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) throw new Error('Muse Video response exceeded the size limit.');
    chunks.push(chunk);
  }

  return Buffer.concat(chunks, length);
}

async function readJob(response: Response): Promise<VideoJob> {
  const body = await boundedBody(response, metadataLimit);
  return videoJob.parse(JSON.parse(body.toString('utf8')));
}

function invalidVideoOutput() {
  return new VideoGenerationFailure('video_invalid_output', 502, 'Meta returned incomplete or invalid MP4 output.', true);
}

async function readVideo(response: Response) {
  if (response.status !== 200 || response.headers.has('content-range')) {
    await response.body?.cancel();
    throw invalidVideoOutput();
  }

  const bytes = await boundedBody(response, outputLimit);
  const size = response.headers.get('content-length');
  const encoding = response.headers.get('content-encoding');
  if (size !== null && (!encoding || encoding === 'identity') && Number(size) !== bytes.length) {
    throw invalidVideoOutput();
  }
  if (!hasCompleteMetaVideo(bytes)) throw invalidVideoOutput();

  return bytes;
}

function rejection(code: string | undefined): VideoGenerationFailure {
  if (code === 'content_policy_violation') {
    return new VideoGenerationFailure('video_provider_rejected', 400, 'Meta declined this video under its content policy. Revise the prompt or references.');
  }

  if (code === 'invalid_request') {
    return new VideoGenerationFailure('video_provider_rejected', 400, 'Meta could not use this prompt or combination of references. Check the clip lengths and try fewer references.');
  }

  return new VideoGenerationFailure('video_provider_failed', 502, 'Meta could not finish rendering this video.');
}

async function submissionError(response: Response): Promise<never> {
  const error = await boundedBody(response, metadataLimit)
    .then(body => errorBody.parse(JSON.parse(body.toString('utf8'))).error)
    .catch(() => undefined);
  if (response.status === 402) {
    throw new VideoGenerationFailure('video_provider_rejected', 402, 'The Meta account has insufficient credits for this video.');
  }

  if (response.status === 400 && error?.code === 'content_policy_violation') {
    throw rejection(error.code);
  }

  throw videoCreationFailure(response.status);
}

export class MetaVideoApi {
  private readonly endpoint: string;

  constructor(apiUrl: string, private readonly key: string) {
    const url = URL.parse(apiUrl);
    if (url?.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new VideoGenerationFailure('video_model_unavailable', 503, 'Invalid Meta video API URL.');
    }

    this.endpoint = trimTrailingSlashes(url.href) + '/videos';
  }

  async generate(payload: object, signal: AbortSignal): Promise<Uint8Array> {
    // The paid POST is never retried, including after a lost response.
    const job = await videoProviderRequest(() => this.create(payload, signal), signal, 'creation');
    const result = await videoProviderRequest(() => this.poll(job, signal), signal, 'completion');
    if (result.status === 'failed') throw rejection(result.error?.code);

    return videoProviderRequest(() => mediaStage('video', 'download', () => this.download(job.id, signal)), signal, 'completion');
  }

  private async create(payload: object, signal: AbortSignal): Promise<VideoJob> {
    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + this.key,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal,
    });

    if (!response.ok) return submissionError(response);
    return readJob(response);
  }

  private async poll(job: VideoJob, signal: AbortSignal): Promise<VideoJob> {
    let current = job;
    while (current.status === 'queued' || current.status === 'in_progress') {
      await timers.setTimeout(pollInterval, undefined, { signal });
      current = await this.read(job.id, 'application/json', readJob, signal);

      if (current.id !== job.id) throw new Error('Unexpected Muse Video job.');
    }

    return current;
  }

  private async download(id: string, signal: AbortSignal): Promise<Buffer> {
    const bytes = await this.read(id + '/content', 'video/mp4', readVideo, signal);
    signal.throwIfAborted();
    return bytes;
  }

  private async read<T>(path: string, accept: string, decode: (response: Response) => Promise<T>, signal: AbortSignal): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(this.endpoint + '/' + path, {
          headers: { Authorization: 'Bearer ' + this.key, Accept: accept },
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
        });

        if (response.ok) return await decode(response);
        await response.body?.cancel();
        if (![408, 429, 500, 502, 503, 504].includes(response.status)) throw new Error('Muse Video read failed.');
      } catch (error) {
        signal.throwIfAborted();

        if (!(error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError'))) throw error;
      }

      if (attempt >= 3) throw new Error('Muse Video read retries exhausted.');
      await timers.setTimeout(pollInterval * 2 ** attempt, undefined, { signal });
    }
  }
}
