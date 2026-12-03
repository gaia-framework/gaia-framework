import { parentPort, workerData } from 'node:worker_threads';
import { GoogleGenAI } from '@google/genai';
import type { GenerateVideoParams } from '../../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import { OMNI_VIDEO_DEADLINE_MS } from '../../../../../domain/models/videos/VideoGenerationRequest.js';
import { normalizeOmniFailure } from './OmniVideoFailure.js';
import { awaitOmniFile, downloadOmniVideo } from './OmniVideoDelivery.js';
import {
  buildOmniRequest,
  decodeOmniVideo,
  extractOmniVideo,
  OMNI_JSON_LIMIT,
  omniOutputByteLimit,
  readBoundedResponse,
  validateOmniDeliveryUrl,
} from './OmniVideoProtocol.js';

const input = workerData as { apiKey: string; params: GenerateVideoParams; maximumBytes?: number };
const maximumBytes = omniOutputByteLimit(input.maximumBytes);
const deadline = AbortSignal.timeout(OMNI_VIDEO_DEADLINE_MS);
const nativeFetch = globalThis.fetch;

// The SDK has no public per-client fetch hook. This override is confined to this request's worker.
globalThis.fetch = async (resource, init) => {
  const url = resource instanceof Request ? resource.url : String(resource);
  validateOmniDeliveryUrl(url);
  const signal = init?.signal ?? (resource instanceof Request ? resource.signal : undefined);

  const response = await nativeFetch(resource, {
    ...init,
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  const limit =
    response.ok && new URL(url).pathname.endsWith('/interactions')
      ? Math.ceil(maximumBytes / 3) * 4 + OMNI_JSON_LIMIT
      : OMNI_JSON_LIMIT;
  const bytes = await readBoundedResponse(response, limit);

  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.set('content-length', String(bytes.length));

  return new Response(Buffer.from(bytes), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

async function run() {
  const ai = new GoogleGenAI({
    apiKey: input.apiKey,
    httpOptions: { timeout: OMNI_VIDEO_DEADLINE_MS, retryOptions: { attempts: 1 } },
  });

  const response = await ai.interactions.create(buildOmniRequest(input.params), {
    timeout: OMNI_VIDEO_DEADLINE_MS,
    fetchOptions: { signal: deadline },
    maxRetries: 0,
  });

  const video = extractOmniVideo(response);

  if (video.data) {
    return decodeOmniVideo(video.data, maximumBytes);
  }

  await awaitOmniFile(
    (name, signal) => ai.files.get({ name, config: { abortSignal: signal } }),
    video.uri!,
    deadline,
    undefined,
    maximumBytes,
  );

  return downloadOmniVideo(video.uri!, input.apiKey, deadline, nativeFetch, maximumBytes);
}

try {
  const bytes = await run();

  parentPort?.postMessage({ bytes });
} catch (error) {
  const failure = normalizeOmniFailure(error, deadline.aborted);
  parentPort?.postMessage({
    failure: {
      code: failure.code,
      status: failure.status,
      message: failure.message,
      uncertain: failure.uncertain,
    },
  });
}
