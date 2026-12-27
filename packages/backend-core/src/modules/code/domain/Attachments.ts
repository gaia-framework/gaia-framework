import type { LLMInfo } from '../../../core/domain/models/llms/LLMInfo.js';
import { field, requireCode } from './Session.js';

export type AttachmentKind = 'image' | 'audio' | 'video';

export type CodeAttachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
};

export const chunkSize = 192 * 1024;
const MiB = 1024 ** 2;
const fileBytes = { image: 20 * MiB, audio: 32 * MiB, video: 128 * MiB };
const formats: Record<AttachmentKind, string[]> = {
  image: ['image/jpeg', 'image/png', 'image/webp'],
  audio: ['audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/ogg', 'audio/webm'],
  video: ['video/mp4'],
};

export function kindOf(mime: string): AttachmentKind {
  const kind = (Object.keys(formats) as AttachmentKind[]).find((key) => formats[key].includes(mime));
  requireCode(kind, 'Unsupported attachment format.', 415);
  return kind;
}

export function attachmentId(value: unknown) {
  requireCode(
    typeof value === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value),
    'Invalid attachment ID.',
  );
  return value;
}

export function uploadPart(input: Record<string, unknown>) {
  const id = attachmentId(input.id);
  const name = field(input.name, 180).trim();
  requireCode(!/[\p{Cc}/\\]/u.test(name) && name !== '.' && name !== '..', 'Invalid file name.');
  const mimeType = field(input.mimeType, 40);
  const { size, offset } = input;
  const limit = fileBytes[kindOf(mimeType)];
  requireCode(typeof size === 'number' && Number.isSafeInteger(size) && size > 0, 'Choose a non-empty file.');
  requireCode(size <= limit, 'File exceeds the upload limit for this format.', 413);
  requireCode(typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0 && offset < size);
  const data = field(input.data, (chunkSize / 3) * 4);
  const bytes = Buffer.from(data, 'base64');
  requireCode(
    bytes.length > 0 &&
      bytes.toString('base64') === data &&
      offset + bytes.length <= size &&
      (bytes.length >= 4096 || offset + bytes.length === size),
    'Invalid attachment data.',
  );
  return { attachment: { id, name, mimeType, size }, offset, bytes };
}

export function mediaKinds(info?: LLMInfo) {
  if (!info || info.disabled) return [];
  return (Object.keys(formats) as AttachmentKind[]).filter((kind) => info.inputModalities?.includes(kind));
}

export function checkAttachments(files: CodeAttachment[], info?: LLMInfo) {
  const supported = mediaKinds(info);
  const limits = info?.inputLimits;
  const count = { image: 0, audio: 0, video: 0 };
  let total = 0;

  for (const file of files) {
    const kind = kindOf(file.mimeType);
    requireCode(supported.includes(kind), 'Choose a model that accepts these attachments.', 422);
    count[kind]++;
    total += file.size;

    const maximum =
      kind === 'video'
        ? limits?.maxVideoUploadBytes
        : kind === 'audio'
          ? limits?.maxAudioUploadBytes
          : undefined;
    requireCode(
      maximum === undefined || file.size <= maximum,
      'File exceeds the selected model’s limit.',
      413,
    );
  }

  requireCode(total <= 128 * MiB, 'Attach at most 128 MiB per message.', 413);
  requireCode(
    files.length <= (limits?.maxAttachments ?? 20) &&
      count.image <= (limits?.maxImages ?? 20) &&
      count.audio <= (limits?.maxAudioFiles ?? 20) &&
      count.video <= (limits?.maxVideos ?? 20),
    'Too many attachments for the selected model.',
    422,
  );
}
