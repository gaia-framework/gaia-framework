import { z } from 'zod';
import { imageOutputOptionsSchema } from './ImageOutputOptionsSchema.js';

export const ImageEditRequestSchema = z
  .object({
    inputMediaIds: z.array(z.string()).min(1).max(4),
    prompt: z.string().min(1).max(16_000),
    ...imageOutputOptionsSchema,
    model: z.string().optional(),
    numberOfImages: z.number().int().min(1).max(4).optional(),
    size: z
      .string()
      .regex(/^(auto|\d{1,4}x\d{1,4})$/)
      .optional()
      .transform((value) => value as 'auto' | `${number}x${number}` | undefined),
  })
  .strict();
