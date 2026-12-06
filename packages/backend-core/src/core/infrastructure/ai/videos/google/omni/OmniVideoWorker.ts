import { parentPort, workerData } from 'node:worker_threads';
import { createGoogleGenAiClient, type GoogleGenAiConnection } from '../../../google/GoogleGenAiConnection.js';
import type { GenerateVideoParams } from '../../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import { OMNI_VIDEO_DEADLINE_MS, VERTEX_OMNI_VIDEO_MODEL, VideoGenerationFailure } from '../../../../../domain/models/videos/VideoGenerationRequest.js';
import { normalizeOmniFailure } from './OmniVideoFailure.js';
import { awaitOmniFile, downloadOmniVideo } from './OmniVideoDelivery.js';
import {
  buildOmniRequest,
  decodeOmniVideo,
  extractOmniVideo,
  OMNI_JSON_LIMIT,
  OMNI_NATIVE_MODEL,
  omniOutputByteLimit,
  boundedVideoJson,
  validateOmniDeliveryUrl,
} from './OmniVideoProtocol.js';

const input = workerData as { connection: GoogleGenAiConnection; params: GenerateVideoParams; maximumBytes?: number };
const maximumBytes = omniOutputByteLimit(input.maximumBytes);
const deadline = AbortSignal.timeout(OMNI_VIDEO_DEADLINE_MS);
const connection = input.connection;

const boundedFetch: typeof fetch = async (resource, init) => {
  const url = resource instanceof Request ? resource.url : String(resource);
  if (connection.kind === 'developer') {
    validateOmniDeliveryUrl(url);
  } else {
    const endpoint = new URL(url);
    const hostname = connection.location === 'global' ? 'aiplatform.googleapis.com' : connection.location + '-aiplatform.googleapis.com';
    const path = '/projects/' + connection.project + '/locations/' + connection.location + '/interactions';
    if (endpoint.origin !== 'https://' + hostname || !endpoint.pathname.endsWith(path)) {
      throw new VideoGenerationFailure('video_invalid_output', 502, 'Unexpected Vertex API endpoint.', true);
    }
  }
  const signal = init?.signal ?? (resource instanceof Request ? resource.signal : undefined);

  const response = await fetch(resource, {
    ...init,
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  const limit =
    response.ok && new URL(url).pathname.endsWith('/interactions')
      ? Math.ceil(maximumBytes / 3) * 4 + OMNI_JSON_LIMIT
      : OMNI_JSON_LIMIT;
  return boundedVideoJson(response, limit);
};

async function run() {
  const ai = createGoogleGenAiClient(connection, {
    httpOptions: { timeout: OMNI_VIDEO_DEADLINE_MS, retryOptions: { attempts: 1 }, fetch: boundedFetch },
  });
  const model = connection.kind === 'vertex' ? VERTEX_OMNI_VIDEO_MODEL.split('/')[1] : OMNI_NATIVE_MODEL;

  const response = await ai.interactions.create(buildOmniRequest(input.params, model), {
    timeout: OMNI_VIDEO_DEADLINE_MS,
    fetchOptions: { signal: deadline },
    maxRetries: 0,
  });

  const video = extractOmniVideo(response, model);

  if (video.data) {
    return decodeOmniVideo(video.data, maximumBytes);
  }

  if (connection.kind === 'vertex') {
    throw new VideoGenerationFailure('video_invalid_output', 502, 'Vertex did not return the requested inline video.', true);
  }
  await awaitOmniFile(
    (name, signal) => ai.files.get({ name, config: { abortSignal: signal } }),
    video.uri!,
    deadline,
    undefined,
    maximumBytes,
  );

  return downloadOmniVideo(video.uri!, connection.apiKey, deadline, fetch, maximumBytes);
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
