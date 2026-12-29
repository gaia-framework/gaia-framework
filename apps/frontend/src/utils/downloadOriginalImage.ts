const MAX_BYTES = 40 * 1024 * 1024;
type OriginalImageFormat = 'png' | 'jpeg' | 'webp' | 'gif';

/** Bounded reading of an authenticated GAIA download. Never re-encode original images. */
export async function readOriginalImage(response: Response, fileName: string, signal: AbortSignal) {
  const bytes = await readBoundedBody(response, signal);
  const format = detectImageFormat(bytes);

  if (!format) {
    throw new Error('Unsupported image');
  }

  const mime = `image/${format}`;
  const declared = response.headers.get('content-type')?.split(';')[0].trim();

  if (declared && declared !== mime && declared !== 'application/octet-stream') {
    throw new Error('Image type mismatch');
  }

  const leafName = fileName.split(/[\\/]/).pop() || 'gaia-image';
  const sanitized = leafName.replace(/[<>:"|?*]/g, '_').replace(/\p{Cc}/gu, '_');
  const stem = sanitized.replace(/\.[^.]+$/, '');
  const extension = format === 'jpeg' ? 'jpg' : format;

  return { blob: new Blob([bytes], { type: mime }), fileName: `${stem}.${extension}` };
}

async function readBoundedBody(response: Response, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.ok || Number(response.headers.get('content-length') ?? 0) > MAX_BYTES) {
    await response.body?.cancel();
    throw new Error('Image unavailable');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing image');
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  const cancel = () => {
    void reader.cancel(signal.reason).catch(() => undefined);
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BYTES) throw new Error('Image exceeds download limit');
      chunks.push(new Uint8Array(value));
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    // Cancelling settles pending reads immediately; an underlying source's cleanup may be slow.
    cancel();
    reader.releaseLock();
  }
  signal.throwIfAborted();
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function detectImageFormat(bytes: Uint8Array): OriginalImageFormat | undefined {
  const signature = String.fromCodePoint(...bytes.slice(0, 12));
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (signature.startsWith('RIFF') && signature.slice(8) === 'WEBP') return 'webp';
  if (signature.startsWith('GIF87a') || signature.startsWith('GIF89a')) return 'gif';
  return undefined;
}

export function saveOriginalImage(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Let the browser's download consume the URL before releasing its bytes.
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
