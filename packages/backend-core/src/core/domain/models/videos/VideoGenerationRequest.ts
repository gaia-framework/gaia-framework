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
  return isOmniVideoModel(model) || miniMaxH3VideoModels.some(id => id === model);
}

export const OMNI_VIDEO_DEADLINE_MS = 10 * 60 * 1000;

export interface VideoReference {
  mediaId: string;
  role: 'reference' | 'firstFrame' | 'lastFrame';
}

export interface VideoGenerationOptions {
  aspectRatio?: '16:9' | '9:16';
  resolution?: '360p' | '720p' | '1080p' | '4k';
  references?: VideoReference[];
}

export interface VideoGenerationContext {
  userId?: string;
  abortSignal?: AbortSignal;
}

export interface ResolvedVideoReference extends VideoReference {
  bytes: Uint8Array;
  mimeType: string;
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
    const hasFrames = options.references?.some(ref => ref.role !== 'reference');
    const hasReferences = options.references?.some(ref => ref.role === 'reference');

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

function validateVideoReferences(references: VideoReference[]): void {
  if (!Array.isArray(references) || references.length > 4) {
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

  if (roles.has('lastFrame') && !roles.has('firstFrame')) {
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
