import { ideogramVideoModels } from './IdeogramVideoModels.js';
import {
  META_VIDEO_ASPECT_RATIOS,
  META_VIDEO_DURATION,
  META_VIDEO_MAX_REFERENCES,
  META_VIDEO_MODEL,
  META_VIDEO_RESOLUTION,
} from './MetaVideoModels.js';
import {
  SAND_MAGI_VIDEO_ASPECT_RATIOS,
  SAND_MAGI_VIDEO_DURATION,
  SAND_MAGI_VIDEO_MAX_REFERENCES,
  SAND_MAGI_VIDEO_MODEL,
  SAND_MAGI_VIDEO_RESOLUTION,
} from './SandVideoModel.js';
import { wanAspectRatios, wanResolutions, wanVideoModels } from './WanVideoModels.js';

export const FLUX_VIDEO_MODEL = 'blackforestlabs/flux-3.1-video';
export const FLUX_VIDEO_MAX_REFERENCES = 8;
export const FLUX_VIDEO_DURATION = { min: 5, max: 20, default: 5 };
export const fluxVideoRenderModes = ['fast', 'quality'] as const;
export const fluxVideoRatios = ['adaptive', '21:9', '2:1', '16:9', '4:3', '1:1', '3:4', '9:16', '9:21'] as const;
export const fluxVideoResolutions = { '720p': 'hd', '1080p': 'fhd', '1440p': 'qhd', '4k': 'uhd' } as const;

export const OMNI_VIDEO_MODEL = 'google/gemini-omni-1.1-flash';
export const VERTEX_OMNI_VIDEO_MODEL = 'vertex/gemini-omni-1.2-flash';

export const miniMaxH3VideoModels = [
  'minimax/MiniMax-H3',
  'minimax/MiniMax-H3-Highspeed',
  'minimax/MiniMax-H3-Lite',
] as const;

export const viduVideoModels = [
  'vidu/viduq3-pro',
  'vidu/viduq3-turbo',
  'vidu/viduq4-preview',
] as const;

export const VIDU_MAX_DURATION = 16;
export const VIDU_DEFAULT_DURATION = 5;

export function viduDurationRange(model: string, mode: 'textToVideo' | 'imageToVideo') {
  const isQ4 = model === 'vidu/viduq4-preview';

  // The preview text endpoint accepts discrete lengths at 720p and rejects the documented 16 seconds.
  if (isQ4 && mode === 'textToVideo') {
    return { min: 5, max: 15, default: VIDU_DEFAULT_DURATION, allowedValues: [5, 10, 15] };
  }

  return { min: isQ4 ? 3 : 1, max: VIDU_MAX_DURATION, default: VIDU_DEFAULT_DURATION };
}

export function isViduVideoModel(model: string): boolean {
  return viduVideoModels.some(id => id === model);
}

export function isOmniVideoModel(model: string): boolean {
  return model === OMNI_VIDEO_MODEL || model === VERTEX_OMNI_VIDEO_MODEL;
}

export function supportsSavedVideoReferences(model: string): boolean {
  return (
    model === FLUX_VIDEO_MODEL ||
    isViduVideoModel(model) ||
    ideogramVideoModels.has(model) ||
    model === META_VIDEO_MODEL ||
    model === SAND_MAGI_VIDEO_MODEL ||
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

/** Compare UUID aliases as the media store does, without rewriting opaque IDs or lookup values. */
export function videoReferenceKey(mediaId: string): string {
  const id = mediaId.trim();
  const value = id.startsWith('{') && id.endsWith('}') ? id.slice(1, -1) : id;
  if (!/^(?:[0-9a-f]{4}-?){7}[0-9a-f]{4}$/i.test(value)) return id;

  return value.replaceAll('-', '').toLowerCase();
}

export interface VideoGenerationOptions {
  operation?: 'generate' | 'edit' | 'extend';
  duration?: number;
  audio?: boolean;
  /** How the first audio clip is used. Omit to follow the prompt. */
  audioReferenceMode?: 'reference' | 'voice' | 'soundtrack';
  renderMode?: 'fast' | 'quality';
  aspectRatio?: 'adaptive' | '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '21:9' | '2:1' | '9:21';
  resolution?: '360p' | '480p' | '720p' | '1080p' | '1440p' | '4k';
  references?: VideoReference[];
}

export function fluxVideoOutputByteLimit(resolution?: VideoGenerationOptions['resolution']): number {
  return (resolution === '4k' ? 256 : 128) * 1024 ** 2;
}

export const ALIBABA_VIDEO_OUTPUT_BYTES = 128 * 1024 ** 2;

export function generatedVideoStorageLimit(model: string, resolution?: VideoGenerationOptions['resolution']): number | undefined {
  if (model === FLUX_VIDEO_MODEL) return fluxVideoOutputByteLimit(resolution);
  return undefined;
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
  if (model === META_VIDEO_MODEL) {
    validateMetaVideoOptions(options);
    return;
  }
  if (options.audioReferenceMode !== undefined) throw invalidVideoOptions();

  if (model === FLUX_VIDEO_MODEL) {
    validateFluxVideoOptions(options);
    return;
  }
  if (options.renderMode !== undefined) throw invalidVideoOptions();

  if (model === SAND_MAGI_VIDEO_MODEL) {
    validateSandVideoOptions(options);
    return;
  }
  const ideogram = ideogramVideoModels.get(model);
  if (ideogram) {
    validateIdeogramVideoOptions(ideogram, options);
    return;
  }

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
      (options.aspectRatio !== undefined && !wanAspectRatios.some(value => value === options.aspectRatio))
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
    options.operation !== undefined
  )
    throw invalidVideoOptions();
  if (options.duration !== undefined) {
    if (!isViduVideoModel(model)) {
      throw new VideoGenerationFailure('invalid_video_options', 400, 'This video model does not accept a duration.');
    }

    const mode = options.references?.length ? 'imageToVideo' : 'textToVideo';
    const { min, max, allowedValues } = viduDurationRange(model, mode);

    if (allowedValues && !allowedValues.includes(options.duration)) {
      throw new VideoGenerationFailure('invalid_video_options', 400,
        `Use ${allowedValues.join(' or ')} seconds for ${model} text-to-video at 720p.`);
    }

    if (!Number.isInteger(options.duration) || options.duration < min || options.duration > max) {
      throw new VideoGenerationFailure('invalid_video_options', 400,
        `Duration must be a whole number from ${min} to ${max} seconds for ${model}.`);
    }
  }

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

  if (isViduVideoModel(model)) {
    const refs = options.references ?? [];
    const q4 = model === 'vidu/viduq4-preview';
    const hasFrames = refs.some(ref => ref.role !== 'reference');
    const hasReferences = refs.some(ref => ref.role === 'reference');
    const invalidFrame = q4 ? hasFrames && hasReferences : refs.length > 1 || hasReferences;

    const invalidResolution = options.resolution !== undefined && options.resolution !== '720p';

    if (invalidFrame || invalidResolution || (hasFrames && options.aspectRatio !== undefined)) {
      throw invalidVideoOptions();
    }

    return;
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

function validateSandVideoOptions(options: VideoGenerationOptions): void {
  const references = options.references ?? [];
  validateVideoReferences(references, SAND_MAGI_VIDEO_MAX_REFERENCES);
  const { min, max } = SAND_MAGI_VIDEO_DURATION;
  if (references.some(reference => reference.role !== 'reference')
    || (options.operation !== undefined && options.operation !== 'generate')
    || (options.audio !== undefined && typeof options.audio !== 'boolean')
    || (options.duration !== undefined && (!Number.isInteger(options.duration) || options.duration < min || options.duration > max))
    || (options.aspectRatio !== undefined && !SAND_MAGI_VIDEO_ASPECT_RATIOS.some(ratio => ratio === options.aspectRatio))
    || (options.resolution !== undefined && options.resolution !== SAND_MAGI_VIDEO_RESOLUTION)) {
    throw invalidVideoOptions();
  }
}

function validateMetaVideoOptions(options: VideoGenerationOptions): void {
  const { operation = 'generate', duration = META_VIDEO_DURATION.default, audioReferenceMode, references = [] } = options;
  const extending = operation === 'extend';
  validateVideoReferences(references, META_VIDEO_MAX_REFERENCES - (extending ? 0 : 1));

  if (options.audio !== undefined || options.renderMode !== undefined ||
      (options.resolution !== undefined && options.resolution !== META_VIDEO_RESOLUTION) ||
      (options.aspectRatio !== undefined && !META_VIDEO_ASPECT_RATIOS.some(ratio => ratio === options.aspectRatio)) ||
      !['generate', 'edit', 'extend'].includes(operation)) {
    throw invalidVideoOptions();
  }

  if (!Number.isInteger(duration) || duration < META_VIDEO_DURATION.min || duration > META_VIDEO_DURATION.max) {
    throw new VideoGenerationFailure('invalid_video_options', 400, 'Muse Video 2 accepts 4–30 whole seconds.');
  }

  if (references.some(ref => ref.role !== 'reference') || (!references.length && operation !== 'generate')) {
    throw new VideoGenerationFailure('invalid_video_options', 400, 'Use the reference role and include a video to edit or continue.');
  }

  if (audioReferenceMode !== undefined && (!references.length || !['reference', 'voice', 'soundtrack'].includes(audioReferenceMode))) {
    throw invalidVideoOptions();
  }
  if (extending && audioReferenceMode === 'soundtrack') {
    throw new VideoGenerationFailure('invalid_video_options', 400, 'A continuation cannot copy a soundtrack. Use an audio reference instead.');
  }
}

function validateIdeogramVideoOptions(
  profile: NonNullable<ReturnType<typeof ideogramVideoModels.get>>,
  options: VideoGenerationOptions,
) {
  const references = options.references ?? [];
  validateVideoReferences(references, profile.references ? 4 : 2);
  const hasFrames = references.some(ref => ref.role !== 'reference');
  const hasGuides = references.some(ref => ref.role === 'reference');
  const { min, max } = profile.duration;

  if ((hasGuides && (!profile.references || hasFrames))
    || (options.operation !== undefined && options.operation !== 'generate')
    || (options.audio !== undefined && (!profile.audio || typeof options.audio !== 'boolean'))
    || (options.aspectRatio !== undefined && (hasFrames || !profile.ratios.includes(options.aspectRatio)))
    || (options.resolution !== undefined && !profile.resolutions.includes(options.resolution))
    || (options.duration !== undefined && (!Number.isInteger(options.duration) || options.duration < min || options.duration > max))) {
    throw invalidVideoOptions();
  }
}

function validateFluxVideoOptions(options: VideoGenerationOptions): void {
  const references = options.references ?? [];
  validateVideoReferences(references, FLUX_VIDEO_MAX_REFERENCES);
  const frames = references.filter(reference => reference.role !== 'reference');

  if (
    (options.operation !== undefined && options.operation !== 'generate' && options.operation !== 'edit') ||
    options.audio !== undefined ||
    (options.renderMode !== undefined && !fluxVideoRenderModes.includes(options.renderMode)) ||
    (options.aspectRatio !== undefined && !fluxVideoRatios.includes(options.aspectRatio)) ||
    (options.resolution !== undefined && !Object.hasOwn(fluxVideoResolutions, options.resolution)) ||
    (frames.length > 0 && (references.length !== 1 || frames[0].role !== 'firstFrame' || options.operation === 'edit')) ||
    (options.operation === 'edit' && references.length === 0)
  ) throw invalidVideoOptions();

  const { duration } = options;
  if (duration !== undefined && duration !== -1 &&
      (!Number.isInteger(duration) || duration < FLUX_VIDEO_DURATION.min || duration > FLUX_VIDEO_DURATION.max)) {
    throw new VideoGenerationFailure('invalid_video_options', 400, 'FLUX 3.1 Video accepts 5–20 seconds or automatic duration.');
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

    const identity = `${reference.role}:${videoReferenceKey(reference.mediaId)}`;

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
