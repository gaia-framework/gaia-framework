import { z } from 'zod';
import { imageEditSizePattern } from '../../../../../domain/models/images/ImageEditing.js';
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
      .regex(imageEditSizePattern)
      .optional()
      .transform((value) => value as 'auto' | `${number}x${number}` | undefined),
  })
  .strict();
