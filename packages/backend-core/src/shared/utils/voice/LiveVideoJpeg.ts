import { z } from 'zod';

const MAX_FRAME_BYTES = 128 * 1024;

// Raw base64 only. No remote URLs, data URIs or persistent media references on the camera channel.
export const liveVideoJpeg = z.string().min(8).max(4 * Math.ceil(MAX_FRAME_BYTES / 3)).base64().refine(value => {
  const bytes = Buffer.from(value, 'base64');

  return bytes.length <= MAX_FRAME_BYTES && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9;
}, 'Expected a JPEG frame of up to 128 KiB.');
