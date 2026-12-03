import { setTimeout as pause } from 'node:timers/promises';
import { VideoGenerationFailure } from '../../../../../domain/models/videos/VideoGenerationRequest.js';
import {
  OMNI_VIDEO_LIMIT,
  readBoundedResponse,
  validateOmniDeliveryUrl,
} from './OmniVideoProtocol.js';

export async function downloadOmniVideo(
  uri: string,
  apiKey: string,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
  maximumBytes = OMNI_VIDEO_LIMIT,
): Promise<Uint8Array> {
  let url = validateOmniDeliveryUrl(uri);

  for (let redirects = 0; redirects <= 3; redirects++) {
    signal.throwIfAborted();
    const headers: Record<string, string> = {};

    if (url.hostname === 'generativelanguage.googleapis.com') {
      headers['x-goog-api-key'] = apiKey;
    }

    const response = await transport(url, { headers, redirect: 'manual', signal }); // NOSONAR -- Readiness checks and redirects depend on the previous response; never parallelize them.

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel(); // NOSONAR -- Readiness checks and redirects depend on the previous response; never parallelize them.

      const location = response.headers.get('location');

      if (!location) {
        break;
      }

      url = validateOmniDeliveryUrl(new URL(location, url).href);
      continue;
    }

    await validateDownloadResponse(response); // NOSONAR -- Validate the current redirect response before reading its bytes.

    return readBoundedResponse(response, maximumBytes);
  }

  throw deliveryFailure();
}

async function validateDownloadResponse(response: Response): Promise<void> {
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();

  if (!response.ok || (mime && !['video/mp4', 'application/octet-stream'].includes(mime))) {
    await response.body?.cancel();

    throw deliveryFailure();
  }
}

type ReadFile = (
  name: string,
  signal: AbortSignal,
) => Promise<{ state?: string; mimeType?: string; sizeBytes?: string }>;

export async function awaitOmniFile(
  readFile: ReadFile,
  uri: string,
  signal: AbortSignal,
  wait: (signal: AbortSignal) => Promise<unknown> = (signal) => pause(5000, undefined, { signal }),
  maximumBytes = OMNI_VIDEO_LIMIT,
): Promise<void> {
  const name = deliveryFileName(uri);

  if (!name) {
    return;
  }

  while (true) {
    signal.throwIfAborted();

    const file = await readFile(name, signal); // NOSONAR -- Readiness checks and redirects depend on the previous response; never parallelize them.

    if ((file.mimeType && file.mimeType !== 'video/mp4') || Number(file.sizeBytes) > maximumBytes) {
      throw deliveryFailure();
    }

    if (file.state === 'ACTIVE') {
      return;
    }

    if (file.state !== 'PROCESSING') {
      throw deliveryFailure();
    }

    await wait(signal); // NOSONAR -- Readiness checks and redirects depend on the previous response; never parallelize them.
  }
}

function deliveryFileName(uri: string): string | undefined {
  const url = validateOmniDeliveryUrl(uri);

  if (url.hostname !== 'generativelanguage.googleapis.com') {
    return undefined;
  }

  return url.pathname.match(/\/(files\/[A-Za-z0-9_-]+)(?::download)?$/)?.[1];
}

function deliveryFailure() {
  return new VideoGenerationFailure(
    'video_delivery_failed',
    502,
    'The generated video could not be downloaded.',
    true,
  );
}
