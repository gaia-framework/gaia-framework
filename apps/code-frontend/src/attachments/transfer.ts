import type { CodeAttachment, CodeClient, InputKind } from '@gaia-framework/code-preview-client';

const chunk = 192 * 1024;
const mib = 1024 ** 2;
const max = { image: 20, video: 128, audio: 32 };
const formats = {
  image: ['image/png', 'image/webp', 'image/jpeg'],
  audio: ['audio/wav', 'audio/mpeg', 'audio/ogg', 'audio/webm', 'audio/mp4'],
  video: ['video/mp4'],
};

export type DraftAttachment = { file: File; info: CodeAttachment; kind: InputKind };

export function accept(kinds: InputKind[]) {
  return kinds.flatMap((kind) => formats[kind] ?? []).join(',');
}

export function addFiles(current: DraftAttachment[], incoming: File[]) {
  if (current.length + incoming.length > 20) throw new Error('Choose up to 20 files.');
  let size = current.reduce((sum, item) => sum + item.info.size, 0);
  const added = incoming.map((file) => {
    const name = file.name.trim();
    if (!name || name.length > 180 || /[\p{Cc}/\\]/u.test(name) || name === '.' || name === '..')
      throw new Error('Rename the file with a shorter, plain file name.');
    const mimeType = file.type
      .toLowerCase()
      .replace('audio/x-wav', 'audio/wav')
      .replace('audio/x-m4a', 'audio/mp4');
    const kind = (Object.keys(formats) as InputKind[]).find((key) => formats[key].includes(mimeType));
    if (!kind) throw new Error('Choose a PNG, JPEG, WebP, supported audio file or MP4 video.');
    if (!file.size || file.size > max[kind] * mib)
      throw new Error('Choose a non-empty file up to ' + max[kind] + ' MiB.');
    size += file.size;
    if (size > 128 * mib) throw new Error('Attach up to 128 MiB per message.');
    return { file, kind, info: { id: crypto.randomUUID(), size: file.size, name, mimeType } };
  });
  return [...current, ...added];
}

export async function upload(
  api: Pick<CodeClient, 'uploadPart'>,
  files: DraftAttachment[],
  signal: AbortSignal,
  progress: (percent: number) => void,
) {
  const total = files.reduce((sum, item) => sum + item.info.size, 0);
  let sent = 0;
  for (const { file, info } of files) {
    for (let offset = 0; offset < file.size; offset += chunk) {
      signal.throwIfAborted();
      const bytes = new Uint8Array(await file.slice(offset, offset + chunk).arrayBuffer());
      let value = '';
      for (let start = 0; start < bytes.length; start += 8192)
        value += String.fromCodePoint(...bytes.subarray(start, start + 8192));
      const part = await api.uploadPart(info, offset, btoa(value), signal);
      if (
        part.offset !== offset + bytes.length ||
        (part.offset === info.size && part.attachment?.id !== info.id)
      )
        throw new Error('Upload incomplete. Retry or attach the file again.');
      sent += bytes.length;
      progress(Math.round((100 * sent) / total));
    }
  }
  signal.throwIfAborted();
}

export async function download(
  api: Pick<CodeClient, 'attachmentPart'>,
  session: string,
  file: CodeAttachment,
  signal: AbortSignal,
) {
  const parts: ArrayBuffer[] = [];
  if (
    !Number.isSafeInteger(file.size) ||
    file.size < 1 ||
    file.size > 128 * mib ||
    !Object.values(formats).some((list) => list.includes(file.mimeType))
  )
    throw new Error('Invalid attachment.');
  for (let offset = 0; offset < file.size;) {
    signal.throwIfAborted();
    const part = await api.attachmentPart(session, file.id, offset, signal);
    const bytes = Uint8Array.from(atob(part.data), (c) => c.codePointAt(0)!);
    if (
      !bytes.length ||
      bytes.length > chunk ||
      part.offset !== offset + bytes.length ||
      part.offset > file.size ||
      part.done !== (part.offset === file.size)
    )
      throw new Error('Incomplete attachment.');
    parts.push(bytes.buffer);
    offset = part.offset;
  }
  return new Blob(parts, { type: file.mimeType });
}
