import {
  validateVideoOptions,
  VideoGenerationFailure,
} from '../../../../domain/models/videos/VideoGenerationRequest.js';
import {
  wanAspectRatios,
  wanResolutions,
  wanVideoModels,
} from '../../../../domain/models/videos/WanVideoModels.js';
import type { GenerateVideoParams } from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';

export function wanModelCatalog() {
  return Array.from(wanVideoModels, ([id, limits]) => {
    const {
      displayName,
      maxDuration,
      maxImages,
      maxVideos,
      maxAudio,
      maxClipSeconds,
      standaloneLastFrame,
    } = limits;
    const referenceLimits = { maxImages, maxVideos, maxAudio, maxClipSeconds, standaloneLastFrame };
    return {
      id,
      displayName,
      providerModel: id.slice('alibaba/'.length),
      provider: 'Alibaba Cloud',
      type: 'video' as const,
      capabilities: {
        textToVideo: true,
        imageToVideo: true,
        referenceImages: true,
        firstLastFrames: true,
        aspectRatios: [...wanAspectRatios],
        resolutions: [...wanResolutions],
        maxReferences: limits.maxImages + limits.maxVideos + limits.maxAudio,
        referenceLimits,
        videoEditing: true,
        videoExtension: true,
        durationControl: true,
        maxDuration,
        outputAudio: true,
        editPreservesDuration: limits.family === 'happywan',
        extensionVideoOnly: limits.family === 'happywan',
      },
    };
  });
}

function invalid(message: string): never {
  throw new VideoGenerationFailure('invalid_video_options', 400, message);
}

type MediaInput = { type: string; url: string };

function commonParameters(input: GenerateVideoParams) {
  return {
    resolution: input.resolution?.toUpperCase(),
    ratio: input.aspectRatio,
    duration: input.duration,
    audio: input.audio,
  };
}

function wanEditInstruction(input: GenerateVideoParams) {
  if (input.operation === 'edit') return 'Edit Video 1. ';
  if (input.operation === 'extend') return 'Extend Video 1. ';
  return '';
}

function wan3Request(
  input: GenerateVideoParams,
  media: MediaInput[],
  videoSeconds: number,
  maximum: number,
) {
  if (videoSeconds + (input.duration === -1 ? 0 : (input.duration ?? 5)) > maximum)
    return invalid('Wan input video and output duration together must fit within 30 seconds.');
  // Wan 3.0 expresses edit and extension intent in the prompt.
  const instruction = wanEditInstruction(input);
  return {
    input: { prompt: instruction + input.prompt, ...(media.length ? { media } : {}) },
    parameters: commonParameters(input),
  };
}

function happyWanRequest(input: GenerateVideoParams, media: MediaInput[]) {
  const operation = input.operation ?? 'generate';
  if (operation === 'extend' && media.some((ref) => ref.type !== 'reference_video'))
    return invalid('HappyWan extension accepts video references only.');
  const auto = !media.length || media.some((ref) => ref.type.endsWith('_frame'));
  const task = operation === 'generate' ? (auto ? 'auto' : 'reference') : operation;
  return {
    input: { prompt: input.prompt, ...(media.length ? { media } : {}) },
    parameters: {
      ...commonParameters(input),
      reference_task_type: task,
      ...(operation === 'edit' ? { ratio: 'adaptive', duration: -1 } : {}),
    },
  };
}

export function wanVideoRequest(input: GenerateVideoParams, model: string) {
  const limits = wanVideoModels.get(model);
  if (!limits) return invalid('Unknown Wan video model.');
  validateVideoOptions(model, input);
  if (
    !input.prompt?.trim() ||
    input.prompt.length > (limits.family === 'happywan' ? 25000 : 20000) ||
    input.input_reference !== undefined
  ) {
    return invalid('Use a prompt within this model’s length limit and saved media references.');
  }
  const counts = { image: 0, video: 0, audio: 0 };
  const seconds = { video: 0, audio: 0 };
  const media = (input.references ?? []).map((ref) => {
    if ('bytes' in ref) {
      if (!['image/jpeg', 'image/webp', 'image/png'].includes(ref.mimeType))
        return invalid('Use JPEG, PNG or WebP reference images.');
      counts.image++;
      const type = {
        reference: 'reference_image',
        firstFrame: 'first_frame',
        lastFrame: 'last_frame',
      }[ref.role];
      return {
        type,
        url: 'data:' + ref.mimeType + ';base64,' + Buffer.from(ref.bytes).toString('base64'),
      };
    }
    const kind = ref.mimeType.startsWith('audio/') ? 'audio' : 'video';
    if (ref.role !== 'reference') return invalid('Start and end frames require an image.');
    if (!Number.isFinite(ref.duration) || ref.duration < (limits.family === 'happywan' ? 2 : 1))
      return invalid('The reference clip is too short.');
    counts[kind]++;
    seconds[kind] += ref.duration;
    return { type: 'reference_' + kind, url: ref.deliveryUrl };
  });
  if (
    counts.image > limits.maxImages ||
    counts.video > limits.maxVideos ||
    counts.audio > limits.maxAudio ||
    seconds.video > limits.maxClipSeconds ||
    seconds.audio > limits.maxClipSeconds
  )
    return invalid('The references exceed this model’s count or duration limit.');
  if (input.operation && input.operation !== 'generate' && !counts.video)
    return invalid('Select a saved video to edit or extend.');
  const body =
    limits.family === 'happywan'
      ? happyWanRequest(input, media)
      : wan3Request(input, media, seconds.video, limits.maxDuration);
  return { model: model.slice('alibaba/'.length), ...body };
}
