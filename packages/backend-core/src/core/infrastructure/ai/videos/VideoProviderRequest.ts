import {
  throwIfVideoAborted,
  VideoGenerationFailure,
} from '../../../domain/models/videos/VideoGenerationRequest.js';

export function videoCreationFailure(status: unknown): VideoGenerationFailure {
  if (status === 410) {
    return new VideoGenerationFailure(
      'video_model_unavailable', 410, 'The provider has retired this video endpoint. Choose another video model.',
    );
  }
  const rejected = typeof status === 'number' && [400, 401, 403, 404, 422, 429].includes(status);
  return new VideoGenerationFailure(
    rejected ? 'video_provider_rejected' : 'video_provider_failed',
    rejected ? status : 502,
    rejected
      ? 'The video provider rejected the request.'
      : 'Video generation could not finish; its provider outcome is uncertain.',
    !rejected,
  );
}

/** A transport failure after submission is not proof that paid work stopped. */
export async function videoProviderRequest<T>(
  action: () => Promise<T>,
  signal: AbortSignal,
  phase: 'creation' | 'completion',
): Promise<T> {
  throwIfVideoAborted(signal, phase === 'completion');

  try {
    return await action();
  } catch (error) {
    throwIfVideoAborted(signal, true);

    if (error instanceof VideoGenerationFailure) {
      if (phase === 'creation' || error.uncertain) throw error;
      throw new VideoGenerationFailure(error.code, error.status, error.message, true);
    }

    const status =
      error && typeof error === 'object' && 'status' in error ? error.status : undefined;
    throw videoCreationFailure(phase === 'creation' ? status : undefined);
  }
}
