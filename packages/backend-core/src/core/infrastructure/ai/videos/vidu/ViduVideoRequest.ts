import sharp from 'sharp';
import {
  inlineReferenceBytes,
  validateVideoOptions,
  VIDU_DEFAULT_DURATION,
  VideoGenerationFailure,
} from '../../../../domain/models/videos/VideoGenerationRequest.js';
import type { GenerateVideoParams } from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';

export async function createViduRequest(model: string, input: GenerateVideoParams) {
  validateVideoOptions(model, input);
  const references = input.references ?? [];
  const maxPrompt = !references.length && model === 'vidu/viduq3-turbo' ? 5000 : 20_000;

  if (!input.prompt?.trim() || input.prompt.length > maxPrompt || input.input_reference !== undefined) {
    throw new VideoGenerationFailure('invalid_video_options', 400,
      `Vidu requires a prompt up to ${maxPrompt} characters and accepts saved media references.`);
  }

  const common = {
    model: model.slice('vidu/'.length),
    prompt: input.prompt,
    duration: input.duration ?? VIDU_DEFAULT_DURATION,
    resolution: '720p',
  };

  if (!references.length) {
    return { route: 'text2video', body: { ...common, aspect_ratio: input.aspectRatio ?? '16:9' } };
  }

  const guidance = references[0].role === 'reference';
  // Frame order at Vidu is positional. The GAIA roles remain authoritative.
  const ordered = guidance ? references : [
    ...references.filter(ref => ref.role === 'firstFrame'),
    ...references.filter(ref => ref.role === 'lastFrame'),
  ];

  const singleFrame = !guidance && ordered.length === 1;
  const route = guidance ? 'reference2video' : singleFrame ? 'img2video' : 'start-end2video';
  const body = {
    ...common,
    ...(singleFrame && { is_rec: false }),
    ...(guidance && input.aspectRatio && { aspect_ratio: input.aspectRatio }),
    images: ordered.map(frame => `data:${frame.mimeType};base64,`),
  };

  let encodedSize = Buffer.byteLength(JSON.stringify(body));
  for (const [index, frame] of ordered.entries()) {
    const bytes = inlineReferenceBytes(frame);
    if (model !== 'vidu/viduq4-preview' && bytes.byteLength >= 10_000_000) {
      throw new VideoGenerationFailure('video_reference_limit', 413, 'Vidu Q3 requires an image smaller than 10 MB.');
    }

    encodedSize += 4 * Math.ceil(bytes.byteLength / 3);
    if (encodedSize > 20_000_000) {
      throw new VideoGenerationFailure('video_reference_limit', 413, 'The encoded Vidu request exceeds 20 MB.');
    }

    const metadata = await sharp(bytes).metadata().catch(() => undefined);
    const { format, width, height, pages } = metadata ?? {};
    if (!width || !height || !['png', 'jpeg', 'webp'].includes(format ?? '') ||
        frame.mimeType !== `image/${format}` || (pages ?? 1) !== 1) {
      throw new VideoGenerationFailure('invalid_video_options', 400, 'Vidu requires a PNG, JPEG or WebP still image.');
    }

    if (model !== 'vidu/viduq4-preview' && Math.max(width, height) >= 4 * Math.min(width, height)) {
      throw new VideoGenerationFailure('invalid_video_options', 400, 'Vidu Q3 requires a frame aspect ratio below 4:1.');
    }

    body.images[index] += Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }

  return { route, body };
}
