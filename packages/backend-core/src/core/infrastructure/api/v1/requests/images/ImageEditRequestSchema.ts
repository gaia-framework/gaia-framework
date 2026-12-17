import { z } from 'zod';
import { imageEditSizePattern } from '../../../../../domain/models/images/ImageEditing.js';
import { imageOutputOptionsSchema } from './ImageOutputOptionsSchema.js';

const mediaId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
export const ImageEditMaskUploadSchema = z.object({
  maskSourceMediaId: mediaId,
  dataUrl: z.string().startsWith('data:image/png;base64,').max(22 + 4 * Math.ceil(10 * 1024 * 1024 / 3)),
}).strict();

export const ImageEditRequestSchema = z
  .object({
    inputMediaIds: z.array(z.string()).min(1).max(10),
    maskMediaId: mediaId.optional(),
    prompt: z.string().min(1).max(16_000),
    ...imageOutputOptionsSchema,
    model: z.string().optional(),
    numberOfImages: z.number().int().min(1).max(10).optional(),
    size: z
      .string()
      .regex(imageEditSizePattern)
      .optional()
      .transform((value) => value as 'auto' | `${number}x${number}` | undefined),
  })
  .strict();
