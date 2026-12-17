import sharp from 'sharp';
import {
  META_VIDEO_DURATION,
  META_VIDEO_PROVIDER_MODEL,
  META_VIDEO_REFERENCE_LIMITS,
  META_VIDEO_RESOLUTION,
} from '../../../../domain/models/videos/MetaVideoModels.js';
import {
  inlineReferenceBytes,
  type ResolvedVideoReference,
  throwIfVideoAborted,
  VideoGenerationFailure,
} from '../../../../domain/models/videos/VideoGenerationRequest.js';
import type { GenerateVideoParams } from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import { metaSafetyIdentifier } from '../../meta/MetaSafetyIdentifier.js';
import { prepareMetaAudio } from './MetaVideoAudio.js';
import { normalizeMetaClip, type MetaClip, type MetaVideoRatio } from './MetaVideoClip.js';

const maxImageBytes = 50_000_000;
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const videoTypes = new Set(['video/mp4', 'video/quicktime']);
const limits = META_VIDEO_REFERENCE_LIMITS;

function invalid(message: string): VideoGenerationFailure {
  return new VideoGenerationFailure('invalid_video_options', 400, message);
}

function dataUrl({ bytes, mimeType }: { bytes: Uint8Array; mimeType: string }) {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return 'data:' + mimeType + ';base64,' + buffer.toString('base64');
}

function mediaKind(mimeType: string) {
  if (imageTypes.has(mimeType)) return 'images';
  if (videoTypes.has(mimeType)) return 'videos';
  if (limits.audioMimeTypes.includes(mimeType)) return 'audio';
  throw invalid('Use JPEG, PNG, GIF or WebP images, MP4 or MOV videos, and WAV, MP3, Ogg, M4A, WebM or FLAC audio.');
}

function groupReferences(references: ResolvedVideoReference[], extending: boolean) {
  const groups: Record<'images' | 'videos' | 'audio', ResolvedVideoReference[]> = {
    images: [],
    videos: [],
    audio: [],
  };
  let total = 0;

  for (const ref of references) {
    const length = inlineReferenceBytes(ref).byteLength;
    total += length;

    if (!length || total > limits.maxTotalBytes) throw invalid('Choose nonempty references totaling up to 128 MiB.');
    groups[mediaKind(ref.mimeType)].push(ref);
  }

  const previous = extending ? groups.videos.shift() : undefined;
  if (groups.images.length > limits.maxImages || groups.videos.length > limits.maxVideos || groups.audio.length > limits.maxAudio) {
    throw invalid('Muse Video 2 supports up to 20 image, 5 video and 5 audio references.');
  }

  return { ...groups, previous };
}

type Groups = ReturnType<typeof groupReferences>;

function validateTags(prompt: string, { images, videos, audio }: Groups) {
  const counts = new Map([['Image', images.length], ['Video', videos.length], ['Audio', audio.length]]);

  for (const [, kind, index] of prompt.matchAll(/@(image|video|audio)(\d+)/gi)) {
    if (index.startsWith('0') || Number(index) > (counts.get(kind) ?? 0)) {
      throw invalid('Check the tags against your references. Use @Image1, @Video1 and @Audio1 in order. Refer to a continuation source as “the previous video”.');
    }
  }
}

function audioCopySource(prompt: string): string | undefined {
  const line = prompt.trimEnd().split('\n').at(-1)?.trim() ?? '';
  const source = /@(Audio|Video)\d+/.exec(line)?.[0];
  if (!source) return undefined;

  // Muse recognizes specific final-line instructions for copying a soundtrack.
  const instruction = line.replace(source, 'source').toLowerCase().replace(/\.$/, '');
  const copies = [
    /^copy the audio from source (?:exactly without any changes|as is)$/,
    /^(?:keep|preserve) the audio from source unchanged$/,
    /^(?:keep|preserve) source['’]s original audio unchanged$/,
    /^use source as the (?:unaltered|unchanged) soundtrack$/,
  ];

  return copies.some(pattern => pattern.test(instruction)) ? source : undefined;
}

function validateReferences(input: GenerateVideoParams, groups: Groups, source?: string) {
  const mode = input.audioReferenceMode;

  if (input.operation === 'edit' && !groups.videos.length) throw invalid('Select a video to edit.');
  if (input.operation === 'extend' && !groups.previous) throw invalid('Select a video to continue.');
  if (groups.previous && (source || mode === 'soundtrack')) throw invalid('Audio copying is unavailable when continuing a video.');
  if (mode && !groups.audio.length) throw invalid('Select an audio reference for this audio mode.');

  if (source && (mode === 'voice' || (mode === 'soundtrack' && source !== '@Audio1'))) {
    throw invalid('Choose a single soundtrack source or use a voice reference.');
  }
}

function preparePrompt(input: GenerateVideoParams, groups: Groups) {
  const mode = input.audioReferenceMode;
  let prompt = input.prompt.trim();
  if (!prompt || input.input_reference !== undefined) throw invalid('Provide a prompt and use saved references.');

  const source = audioCopySource(prompt);
  validateReferences(input, groups, source);

  if (mode === 'voice') prompt += '\nThe speaker uses the voice from @Audio1.';
  if (mode === 'soundtrack' && !source) prompt += '\nCopy the audio from @Audio1 as is.';

  if ([...prompt].length > 32_000) throw invalid('The Muse Video prompt including audio directions must fit in 32,000 characters.');
  validateTags(prompt, groups);
  return { prompt, source };
}

async function imageInput(ref: ResolvedVideoReference) {
  const bytes = inlineReferenceBytes(ref);
  if (bytes.byteLength > maxImageBytes) throw invalid('Each Muse Video image must be 50 MB or smaller.');

  const metadata = await sharp(bytes).metadata().catch(() => undefined);
  if (!metadata || ![metadata.width, metadata.height].every(side => side >= 16 && side <= 16_384)) {
    throw invalid('Use a readable image with sides between 16 and 16,384 pixels.');
  }

  return { image_url: dataUrl({ bytes, mimeType: ref.mimeType }) };
}

function videoInput(clip: MetaClip) {
  return { video_url: dataUrl(clip) };
}

function remainingBudget(available: number, clip?: MetaClip) {
  const bytes = clip?.bytes.byteLength ?? 0;
  if (bytes > available) {
    throw new VideoGenerationFailure('video_reference_limit', 413, 'The prepared references exceed 128 MiB. Choose smaller clips.');
  }
  return available - bytes;
}

async function prepareVideos(groups: Groups, ratio: MetaVideoRatio | undefined, signal: AbortSignal) {
  const previous = groups.previous ? await normalizeMetaClip(groups.previous, signal, ratio) : undefined;
  let frames = previous?.frames ?? 0;
  const clips: MetaClip[] = [];
  const imageBytes = groups.images.reduce((total, ref) => total + inlineReferenceBytes(ref).byteLength, 0);
  let remaining = remainingBudget(limits.maxTotalBytes - imageBytes, previous);

  for (const ref of groups.videos) {
    // Transcode one at a time to bound temporary space and memory per request.
    const clip = await normalizeMetaClip(ref, signal);
    frames += clip.frames;
    remaining = remainingBudget(remaining, clip);
    if (frames > limits.maxClipSeconds * 24) throw invalid('Keep all video inputs within 30 seconds combined.');
    clips.push(clip);
  }

  return { clips, previous, remaining };
}

export async function createMetaVideoRequest(input: GenerateVideoParams, signal: AbortSignal) {
  const groups = groupReferences(input.references ?? [], input.operation === 'extend');
  const { prompt, source } = preparePrompt(input, groups);
  const images = await Promise.all(groups.images.map(imageInput));
  const ratio = input.aspectRatio as MetaVideoRatio | undefined;
  const { clips, previous, remaining } = await prepareVideos(groups, ratio, signal);

  if (source?.startsWith('@Video') && !clips[Number(source.slice(6)) - 1].hasAudio) {
    throw invalid('Select a video with an audio track to copy its sound.');
  }

  const audio = await prepareMetaAudio(groups.audio, remaining, signal);
  throwIfVideoAborted(signal);

  return {
    model: META_VIDEO_PROVIDER_MODEL,
    prompt,
    ratio: ratio ?? previous?.ratio ?? '16:9',
    resolution: META_VIDEO_RESOLUTION,
    duration: input.duration ?? META_VIDEO_DURATION.default,
    safety_identifier: metaSafetyIdentifier(input.userId),
    ...(images.length && { reference_images: images }),
    ...(clips.length && { reference_videos: clips.map(videoInput) }),
    ...(audio.length && { reference_audios: audio.map(clip => ({ audio_url: dataUrl(clip) })) }),
    ...(previous && { previous_video: videoInput(previous) }),
  };
}
