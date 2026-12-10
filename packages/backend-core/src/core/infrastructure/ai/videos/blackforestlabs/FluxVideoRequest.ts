import {
  FLUX_VIDEO_MODEL,
  fluxVideoResolutions,
  inlineReferenceBytes,
  validateVideoOptions,
  VideoGenerationFailure,
  type ResolvedVideoReference,
} from '../../../../domain/models/videos/VideoGenerationRequest.js';
import type { GenerateVideoParams } from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';

function referenceType(reference: ResolvedVideoReference): 'image' | 'video' | 'audio' {
  const type = reference.mimeType.split('/')[0];
  if (type === 'image' || type === 'video' || type === 'audio') return type;
  throw new VideoGenerationFailure('invalid_video_options', 400, 'FLUX accepts image, video, or audio references.');
}

function dataUri(reference: ResolvedVideoReference) {
  return `data:${reference.mimeType};base64,${Buffer.from(inlineReferenceBytes(reference)).toString('base64')}`;
}

export function createFluxVideoRequest({ prompt, references = [], ...options }: GenerateVideoParams) {
  validateVideoOptions(FLUX_VIDEO_MODEL, { ...options, references });
  const duration = options.duration === -1 ? 'auto' : options.duration;
  const aspectRatio = options.aspectRatio === 'adaptive' ? 'auto' : options.aspectRatio;
  const resolution = fluxVideoResolutions[options.resolution as keyof typeof fluxVideoResolutions];
  const body = { prompt, mode: options.renderMode, aspect_ratio: aspectRatio, duration, resolution };
  const frame = references.find(reference => reference.role === 'firstFrame');
  if (frame) {
    if (referenceType(frame) !== 'image') {
      throw new VideoGenerationFailure('invalid_video_options', 400, 'Supply one start-frame image on its own.');
    }
    return { ...body, start_frame: dataUri(frame) };
  }

  const media = references.map(reference => ({ type: referenceType(reference), base64: dataUri(reference) }));
  if (options.operation === 'edit' && !media.some(reference => reference.type === 'video')) {
    throw new VideoGenerationFailure('invalid_video_options', 400, 'Choose a saved video to edit.');
  }
  return media.length ? { ...body, references: media } : body;
}
