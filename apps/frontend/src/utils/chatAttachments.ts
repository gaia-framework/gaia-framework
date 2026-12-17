import type { LLMInfo, ModelInputLimits } from '@gaia-framework/browser-sdk';
import type { Base64File } from '../types';

export const audioFormats: ReadonlyMap<string, string> = new Map([
  ['audio/mpeg', 'mp3'],
  ['audio/wav', 'wav'],
  ['audio/mp4', 'm4a'],
  ['audio/ogg', 'ogg'],
  ['audio/webm', 'webm'],
]);

const audioAliases = new Map([
  ['audio/mp3', 'audio/mpeg'],
  ['audio/x-wav', 'audio/wav'],
  ['audio/wave', 'audio/wav'],
  ['audio/x-m4a', 'audio/mp4'],
  ['audio/m4a', 'audio/mp4'],
  ['application/ogg', 'audio/ogg'],
]);

export const chatAttachmentTypes = [
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'video/mp4',
  ...audioFormats.keys(), ...Array.from(audioFormats.values(), ext => `.${ext}`),
].join(',');

function mediaType(type: string) {
  const mime = type.split(';')[0].trim().toLowerCase();
  return audioAliases.get(mime) ?? mime;
}

export function attachmentMime(file: File) {
  const mime = mediaType(file.type);
  const extension = file.name.split('.').pop()?.toLowerCase();
  if (mime === 'video/mp4' && extension === 'm4a') return 'audio/mp4';
  if (mime === 'video/webm' && extension === 'webm') return 'audio/webm';
  if (mime.startsWith('image/') || mime === 'video/mp4' || audioFormats.has(mime)) return mime;
  if (!mime || mime === 'application/octet-stream') {
    for (const [type, ext] of audioFormats) {
      if (ext === extension) return type;
    }
    if (extension === 'mp4') return 'video/mp4';
  }
  return undefined;
}

// Some file pickers label every .webm as video. Inspect ambiguous containers
// before creating an audio attachment. The server independently checks tracks.
export async function acceptsWebmTracks(file: File, type: string) {
  if (type !== 'audio/webm' || mediaType(file.type) === type) return true;

  const video = document.createElement('video');
  const source = URL.createObjectURL(file);
  try {
    return await new Promise<boolean>(resolve => {
      const timeout = window.setTimeout(() => resolve(false), 10_000);
      video.preload = 'metadata';
      video.onloadedmetadata = () => {
        window.clearTimeout(timeout);
        resolve(video.videoWidth === 0 && video.videoHeight === 0);
      };
      video.onerror = () => {
        window.clearTimeout(timeout);
        resolve(false);
      };
      video.src = source;
    });
  } finally {
    video.onloadedmetadata = null;
    video.onerror = null;
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(source);
  }
}

export function recordedAudioFile(blob: Blob) {
  // An audio-only MediaRecorder stream can still have a video container MIME.
  const type = mediaType(blob.type).replace(/^video\/(mp4|webm)$/, 'audio/$1');
  const extension = audioFormats.get(type);
  if (!extension || !blob.size) return undefined;
  return new File([blob], `Recording.${extension}`, { type });
}

export function chatAttachmentKind(type: string): 'audio' | 'video' | 'image' {
  if (type.startsWith('audio/')) return 'audio';
  if (type === 'video/mp4') return 'video';
  return 'image';
}

const MIB = 1024 * 1024;
const LEGACY_MAX_FILES = 5;
const INLINE_BUDGET = 24 * MIB;

function positive(limit?: number): number | undefined {
  return limit && Number.isSafeInteger(limit) && limit > 0 ? limit : undefined;
}

export function attachmentCapacity(limits: ModelInputLimits | undefined, savedCount: number) {
  const maximum = positive(limits?.maxAttachments);
  return maximum === undefined ? LEGACY_MAX_FILES : Math.max(0, maximum - savedCount);
}

type AttachmentSize = { type: string; dataLength: number; uploadBytes?: number };

export function attachmentSize({ type, data, sourceFile }: Base64File): AttachmentSize {
  return sourceFile
    ? { type, dataLength: 4 * Math.ceil(sourceFile.size / 3), uploadBytes: sourceFile.size }
    : { type, dataLength: data.length };
}

/** Use the same budget before allocating base64 strings and on every subsequent model change. */
export function attachmentLimitIssue(files: AttachmentSize[], savedCount: number, limits?: ModelInputLimits) {
  const counts = { image: savedCount, audio: 0, video: 0 };
  let bytes = 0;
  for (const file of files) {
    counts[chatAttachmentKind(file.type)]++;
    const direct = file.type === 'video/mp4' ? limits?.maxVideoUploadBytes : limits?.uploadPartBytes && limits.maxAudioUploadBytes;
    if (file.uploadBytes && direct) {
      if (file.uploadBytes > direct) return 'This recording exceeds the selected model’s upload limit.';
      continue;
    }
    bytes += file.dataLength + `data:${file.type};base64,`.length;
  }

  const total = positive(limits?.maxAttachments);
  if (total && files.length + savedCount > total) return `Choose up to ${total} attachments for this model.`;
  if (!total && files.length > LEGACY_MAX_FILES) return `Choose up to ${LEGACY_MAX_FILES} files for this model.`;

  const kinds = [
    [counts.image, positive(limits?.maxImages), 'image'],
    [counts.audio, positive(limits?.maxAudioFiles), 'audio file'],
    [counts.video, positive(limits?.maxVideos), 'video'],
  ] as const;
  for (const [count, maximum, kind] of kinds) {
    if (maximum && count > maximum) {
      return `This model accepts up to ${maximum} ${kind}${maximum === 1 ? '' : 's'}. Remove ${count - maximum} or choose another model.`;
    }
  }

  const budget = Math.min(positive(limits?.maxInlineBytes) ?? INLINE_BUDGET, INLINE_BUDGET);
  if (bytes > budget && (limits?.maxInlineBytes || counts.audio || counts.video)) {
    const size = Math.floor(budget * 0.75 / MIB);
    return size ? `Use smaller files or remove attachments. Allow about ${size} MiB total before encoding.`
      : 'These files exceed the upload limit. Choose smaller files or remove attachments.';
  }
}

export function chatAttachmentIssue(
  files: Base64File[],
  model: Pick<LLMInfo, 'inputModalities' | 'inputLimits'> | undefined,
  voice: boolean,
  savedCount = 0,
) {
  const kinds = new Set(files.map(file => chatAttachmentKind(file.type)));
  const audio = kinds.has('audio');
  const video = kinds.has('video');
  if (voice && (audio || video)) return 'Voice mode can only send images. End the call or remove audio and video attachments.';
  const blockedAudio = audio && !model?.inputModalities?.includes('audio');
  const blockedVideo = video && !model?.inputModalities?.includes('video');
  if (blockedAudio && blockedVideo) return 'This model can’t read audio or video. Choose a model that supports both or remove these attachments.';
  if (blockedAudio) return 'This model can’t read audio. Choose an audio-capable model or remove the audio.';
  if (blockedVideo) return 'This model can’t read video. Choose a video-capable model or remove the video.';
  const maxDuration = positive(model?.inputLimits?.maxAudioDurationSeconds);
  if (maxDuration && files.some(file => file.type.startsWith('audio/') && (file.durationSeconds ?? 0) > maxDuration)) {
    return `Choose recordings up to ${maxDuration} seconds each for this model.`;
  }
  return attachmentLimitIssue(files.map(attachmentSize), savedCount, model?.inputLimits);
}
