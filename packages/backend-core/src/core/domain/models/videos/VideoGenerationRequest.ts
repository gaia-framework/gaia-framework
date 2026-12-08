import { wanAspectRatios, wanResolutions, wanVideoModels } from './WanVideoModels.js';

export const OMNI_VIDEO_MODEL = 'google/gemini-omni-1.1-flash';
export const VERTEX_OMNI_VIDEO_MODEL = 'vertex/gemini-omni-1.2-flash';

export const miniMaxH3VideoModels = [
  'minimax/MiniMax-H3',
  'minimax/MiniMax-H3-Highspeed',
  'minimax/MiniMax-H3-Lite',
] as const;

export function isOmniVideoModel(model: string): boolean {
  return model === OMNI_VIDEO_MODEL || model === VERTEX_OMNI_VIDEO_MODEL;
}

export function supportsSavedVideoReferences(model: string): boolean {
  return (
    wanVideoModels.has(model) ||
    isOmniVideoModel(model) ||
    miniMaxH3VideoModels.some((id) => id === model)
  );
}

export const OMNI_VIDEO_DEADLINE_MS = 10 * 60 * 1000;

export interface VideoReference {
  mediaId: string;
  role: 'reference' | 'firstFrame' | 'lastFrame';
}

export interface VideoGenerationOptions {
  operation?: 'generate' | 'edit' | 'extend';
  duration?: number;
  audio?: boolean;
  aspectRatio?: 'adaptive' | '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '21:9';
  resolution?: '360p' | '480p' | '720p' | '1080p' | '4k';
  references?: VideoReference[];
}

export interface VideoGenerationContext {
  userId?: string;
  abortSignal?: AbortSignal;
}

export type ResolvedVideoReference = VideoReference & { mimeType: string } & (
    { bytes: Uint8Array } | { deliveryUrl: string; duration: number }
  );

export function inlineReferenceBytes(reference: ResolvedVideoReference): Uint8Array {
  if ('bytes' in reference) return reference.bytes;
  throw invalidVideoOptions();
}

export class VideoGenerationFailure extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
    public readonly uncertain = false,
  ) {
    super(message);
    this.name = 'VideoGenerationFailure';
  }
}

export function normalizeVideoModel(model: string): string {
  return model === 'gemini-omni-1.1-flash' ? OMNI_VIDEO_MODEL : model;
}

export function throwIfVideoAborted(signal?: AbortSignal, uncertain = false): void {
  if (!signal?.aborted) {
    return;
  }

  const timedOut = signal.reason?.name === 'TimeoutError';

  throw new VideoGenerationFailure(
    timedOut ? 'video_timeout' : 'video_cancelled',
    timedOut ? 504 : 499,
    uncertain
      ? 'Video generation stopped; its provider outcome is uncertain.'
      : 'Video generation was stopped.',
    uncertain,
  );
}

export function validateVideoOptions(model: string, options: VideoGenerationOptions): void {
  const wan = wanVideoModels.get(model);
  if (wan) {
    if (
      (options.operation !== undefined &&
        !['generate', 'edit', 'extend'].includes(options.operation)) ||
      (options.audio !== undefined && typeof options.audio !== 'boolean') ||
      (options.duration !== undefined &&
        options.duration !== -1 &&
        (!Number.isInteger(options.duration) ||
          options.duration < 2 ||
          options.duration > wan.maxDuration)) ||
      (options.resolution !== undefined &&
        !wanResolutions.some((value) => value === options.resolution)) ||
      (options.aspectRatio !== undefined && !wanAspectRatios.includes(options.aspectRatio))
    )
      throw invalidVideoOptions();
    const refs = options.references ?? [];
    validateVideoReferences(
      refs,
      wan.maxImages + wan.maxVideos + wan.maxAudio,
      wan.standaloneLastFrame,
    );
    const frames = refs.some((ref) => ref.role !== 'reference');
    const changesVideo = options.operation === 'edit' || options.operation === 'extend';
    if (
      (frames && (refs.some((ref) => ref.role === 'reference') || changesVideo)) ||
      (changesVideo && !refs.length) ||
      ((frames || (changesVideo && wan.family === 'happywan')) &&
        options.aspectRatio &&
        options.aspectRatio !== 'adaptive') ||
      (wan.family === 'happywan' &&
        options.operation === 'edit' &&
        options.duration !== undefined &&
        options.duration !== -1)
    ) {
      throw invalidVideoOptions();
    }
    return;
  }
  if (
    options.audio !== undefined ||
    options.operation !== undefined ||
    options.duration !== undefined
  )
    throw invalidVideoOptions();
  const hasOptions =
    options.aspectRatio !== undefined ||
    options.resolution !== undefined ||
    options.references !== undefined;

  if (!supportsSavedVideoReferences(model)) {
    if (hasOptions) {
      throw invalidVideoOptions();
    }

    return;
  }

  if (options.aspectRatio !== undefined && !['16:9', '9:16'].includes(options.aspectRatio)) {
    throw invalidVideoOptions();
  }

  if (
    options.resolution !== undefined &&
    !['360p', '720p', '1080p', '4k'].includes(options.resolution)
  ) {
    throw invalidVideoOptions();
  }

  if (options.references !== undefined) {
    validateVideoReferences(options.references);
  }

  if (!isOmniVideoModel(model)) {
    const hasFrames = options.references?.some((ref) => ref.role !== 'reference');
    const hasReferences = options.references?.some((ref) => ref.role === 'reference');

    if (
      options.resolution !== undefined ||
      (hasFrames && (options.aspectRatio !== undefined || hasReferences))
    ) {
      throw invalidVideoOptions();
    }
  }
}

function invalidVideoOptions(): VideoGenerationFailure {
  return new VideoGenerationFailure(
    'invalid_video_options',
    400,
    'Unsupported video generation options.',
  );
}

function validateVideoReferences(
  references: VideoReference[],
  max = 4,
  standaloneLastFrame = false,
): void {
  if (!Array.isArray(references) || references.length > max) {
    throw invalidVideoOptions();
  }

  const roles = new Set<string>();
  const entries = new Set<string>();

  for (const reference of references) {
    validateVideoReference(reference);

    if (reference.role !== 'reference' && roles.has(reference.role)) {
      throw invalidVideoOptions();
    }

    const identity = `${reference.role}:${reference.mediaId}`;

    if (entries.has(identity)) {
      throw invalidVideoOptions();
    }

    roles.add(reference.role);
    entries.add(identity);
  }

  if (!standaloneLastFrame && roles.has('lastFrame') && !roles.has('firstFrame')) {
    throw invalidVideoOptions();
  }
}

function validateVideoReference(reference: VideoReference): void {
  if (
    !reference ||
    typeof reference.mediaId !== 'string' ||
    !reference.mediaId.trim() ||
    !['reference', 'firstFrame', 'lastFrame'].includes(reference.role)
  ) {
    throw invalidVideoOptions();
  }
}
