import { z } from "zod";

const jsonArray = (maxEntries: number, maxLength: number) => z.preprocess(value => {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}, z.array(z.string().min(1).max(maxLength)).max(maxEntries).optional());

const optionalBoolean = z.preprocess(value => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}, z.boolean().optional());

export const RecognizeSpeechRequestSchema = z.object({
  platform: z.string().trim().min(1).max(80).optional(),
  model: z.string().trim().min(1).max(160).optional(),
  prompt: z.string().max(4096).optional(),
  keywords: jsonArray(1000, 100),
  languages: jsonArray(10, 35),
  mode: z.enum(['verbatim', 'smart']).optional(),
  diarization: optionalBoolean,
  timestamps: optionalBoolean,
  stream: optionalBoolean,
}).strict();
