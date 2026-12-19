import { z } from 'zod';

const MAX_BYTES = 128 * 1024;

// Only one bounded Annex B access unit per message, never a media URL or file.
export const liveVideoH264 = z.object({
  h264: z.string().min(8).max(4 * Math.ceil(MAX_BYTES / 3)).base64().refine(value => {
    const data = Buffer.from(value, 'base64');

    return data.length <= MAX_BYTES && data[0] === 0 && data[1] === 0
      && (data[2] === 1 || (data[2] === 0 && data[3] === 1));
  }, 'Expected H.264 Annex B camera data.'),
  timestampMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  sequence: z.number().int().min(0).max(0x7fffffff)
}).strict();
