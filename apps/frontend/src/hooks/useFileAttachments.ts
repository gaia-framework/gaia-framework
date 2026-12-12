import type { ModelInputLimits } from '@gaia-framework/browser-sdk';
import type { ChangeEvent, ClipboardEvent } from 'react';
import { toast } from 'react-toastify';
import type { DraftEntry } from '../contexts/ComposerDrafts';
import { acceptsWebmTracks, attachmentLimitIssue, attachmentMime, attachmentSize } from '../utils/chatAttachments';
import { convertFileToBase64 } from '../utils/fileUtils';

const MAX_BYTES = 25 * 1024 * 1024;

// Overlapping paste, picker and recording reads reserve their full sizes on the originating draft.
const pending = new WeakMap<DraftEntry, Set<{ type: string; dataLength: number }>>();

async function mediaDuration(file: File, type: string): Promise<number | undefined> {
  const audio = document.createElement(type === 'video/mp4' ? 'video' : 'audio');
  if (!audio.canPlayType(file.type) || typeof URL.createObjectURL !== 'function') return undefined;

  const url = URL.createObjectURL(file);
  try {
    return await new Promise(resolve => {
      const timer = window.setTimeout(() => resolve(undefined), 5000);
      const done = () => {
        window.clearTimeout(timer);
        resolve(Number.isFinite(audio.duration) ? audio.duration : undefined);
      };
      audio.preload = 'metadata';
      audio.onloadedmetadata = done;
      audio.onerror = done;
      audio.src = url;
    });
  } finally {
    audio.onloadedmetadata = null;
    audio.onerror = null;
    audio.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

export function useFileAttachments(entry: DraftEntry, limits?: ModelInputLimits) {
  async function append(files: File[]) {
    const supported = files.flatMap(file => {
      const type = attachmentMime(file);
      return type ? [{ file, type }] : [];
    });
    if (supported.length !== files.length) toast.error('Choose an image, MP4 video, or MP3, WAV, M4A, Ogg or WebM audio file.');

    const directLimit = (type: string) => type.startsWith('audio/') && limits?.uploadPartBytes
      ? limits.maxAudioUploadBytes : type === 'video/mp4' && limits?.maxVideoUploadBytes;
    const valid = supported.filter(({ file, type }) => file.size > 0 && file.size <= (directLimit(type) || MAX_BYTES));
    if (valid.length !== supported.length) {
      const failed = supported.find(item => !valid.includes(item));
      const max = (failed && directLimit(failed.type)) || MAX_BYTES;
      toast.error('Choose a nonempty file up to ' + (max / 1048576).toFixed(1) + ' MiB.');
    }
    if (!valid.length) return false;

    const draft = entry.get();
    const reserved = pending.get(entry) ?? new Set();
    const incoming = valid.map(({ file, type }) => ({ type, dataLength: 4 * Math.ceil(file.size / 3), uploadBytes: directLimit(type) ? file.size : undefined }));
    const issue = attachmentLimitIssue([...draft.files.map(attachmentSize), ...reserved, ...incoming], draft.images.length, limits);
    if (issue) {
      toast.error(issue);
      return false;
    }
    pending.set(entry, reserved);
    incoming.forEach(item => reserved.add(item));
    entry.update({ reading: draft.reading + valid.length });
    const results = await Promise.allSettled(valid.map(async ({ file, type }) => {
      if (!await acceptsWebmTracks(file, type)) return null;
      const durationSeconds = type.startsWith('audio/') || directLimit(type) ? await mediaDuration(file, type) : undefined;
      if (directLimit(type)) return { name: file.name, type, data: '', sourceFile: file, durationSeconds };
      const { data } = await convertFileToBase64(file);
      return { name: file.name, type, data, durationSeconds };
    }));
    incoming.forEach(item => reserved.delete(item));
    const decoded = results.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
    if (results.some(result => result.status === 'rejected')) toast.error('An attachment could not be read. Please select it again.');
    if (results.some(result => result.status === 'fulfilled' && !result.value)) {
      toast.error('Choose an audio-only WebM file or an MP4 video.');
    }
    entry.update({ files: [...entry.get().files, ...decoded], reading: entry.get().reading - valid.length });
    return decoded.length === valid.length;
  }

  return {
    append,
    handleAttachment: (event: ChangeEvent<HTMLInputElement>) => append(Array.from(event.target.files ?? [])),
    handlePaste: (event: ClipboardEvent<HTMLTextAreaElement>) => append(Array.from(event.clipboardData.items)
      .filter(item => item.kind === 'file')
      .map(item => item.getAsFile()).filter((file): file is File => file !== null)),
    removeFile: (index: number) => entry.update({ files: entry.get().files.filter((_, i) => i !== index) }),
  };
}
