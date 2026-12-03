import { VideoGenerationFailure } from '../../../../../domain/models/videos/VideoGenerationRequest.js';

/** Only fixed categories leave the adapter. Provider messages may contain user input. */
export function normalizeOmniFailure(error: unknown, timedOut = false): VideoGenerationFailure {
  const known = knownOmniFailure(error);

  if (known) {
    return known;
  }

  if (timedOut) {
    return new VideoGenerationFailure(
      'video_timeout',
      504,
      'Video generation timed out; its provider outcome is uncertain.',
      true,
    );
  }

  const failure = error as { status?: number; code?: number; message?: string };
  const status = failure?.status ?? failure?.code;
  const text = typeof failure?.message === 'string' ? failure.message : '';

  return providerFailure(status, text);
}

function knownOmniFailure(error: unknown): VideoGenerationFailure | undefined {
  let current = error;

  // The installed SDK wraps fetch failures. Unwrap only our typed failure, never provider text.
  for (let depth = 0; depth < 4; depth++) {
    if (current instanceof VideoGenerationFailure) {
      return current;
    }

    current = current instanceof Error ? current.cause : undefined;
  }

  return undefined;
}

function providerFailure(status: number | undefined, text: string): VideoGenerationFailure {
  if (status === 401 || status === 403) {
    return new VideoGenerationFailure(
      'video_access_denied',
      403,
      'The video model is not accessible with the configured credential.',
    );
  }

  if (status === 429) {
    return new VideoGenerationFailure('video_quota', 429, 'The video provider quota was exceeded.');
  }

  if (/safety|moderation|prohibited|blocked.*policy/i.test(text)) {
    return new VideoGenerationFailure(
      'video_moderation',
      422,
      'The video provider blocked this request.',
    );
  }

  if (status === 404) {
    return unavailableModel();
  }

  if (status === 400) {
    return rejectedRequest(text);
  }

  return new VideoGenerationFailure(
    'video_provider_failed',
    502,
    'Video generation failed; its provider outcome may be uncertain.',
    true,
  );
}

function unavailableModel(): VideoGenerationFailure {
  return new VideoGenerationFailure(
    'video_model_unavailable',
    503,
    'The requested video model is unavailable through the configured API.',
  );
}

function rejectedRequest(text: string): VideoGenerationFailure {
  if (
    /model.*(?:not supported|unsupported|not available)|(?:not supported|unsupported).*model/i.test(
      text,
    )
  ) {
    return unavailableModel();
  }

  if (/billing|paid tier|paid account/i.test(text)) {
    return new VideoGenerationFailure(
      'video_access_denied',
      403,
      'This video model requires enabled billing or additional access.',
    );
  }

  if (/response_format|resolution|aspect_ratio|delivery|unknown field|invalid.*field/i.test(text)) {
    return new VideoGenerationFailure(
      'video_provider_options_rejected',
      400,
      `The video provider rejected the documented output controls${rejectedControls(text)}.`,
    );
  }

  return new VideoGenerationFailure(
    'video_provider_rejected',
    400,
    'The video provider rejected this request.',
  );
}

function rejectedControls(text: string): string {
  // Finite field names only. Never return a provider message or arbitrary field path.
  const controls = [
    'response_format',
    'resolution',
    'aspect_ratio',
    'delivery',
    'background',
    'store',
    'stream',
  ].filter((field) => text.includes(field));

  return controls.length ? ` (${controls.join(', ')})` : '';
}
