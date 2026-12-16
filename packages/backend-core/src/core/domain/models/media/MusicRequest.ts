import { z } from 'zod';

export const musicRequest = z.strictObject({
  prompt: z.string().trim().min(1).max(8000),
  model: z.string().trim().min(1).max(200).optional(),
  format: z.enum(['mp3', 'wav']).optional(),
  referenceMediaId: z.string().trim().min(1).max(200).optional(),
  editMediaId: z.string().trim().min(1).max(200).optional(),
}).refine(value => !(value.referenceMediaId && value.editMediaId), {
  message: 'Choose either a reference or a song to edit.',
});

export type MusicRequest = z.infer<typeof musicRequest>;
