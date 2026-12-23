import { z } from "zod";
import { imageOutputOptionsSchema } from './ImageOutputOptionsSchema.js';

export const ImageGenerationRequestSchema = z.object({
  ...imageOutputOptionsSchema,
  operation: z.enum(['upscale', 'layers', 'cutout']).optional(),
  sourceMediaId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(),
  prompt: z.string(),
  model: z.string().optional(),
  numberOfImages: z.number().int().min(1).max(10).optional(),
  size: z.string().max(32).optional(),
});

const mediaId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);

export const layerDocumentRequest = z.union([
  z.object({ sourceMediaId: mediaId, layerDocumentId: mediaId }).strict(),
  z.object({ sourceMediaId: mediaId }).strict(),
  z.object({
    sourceMediaId: mediaId,
    model: z.string().trim().min(1).max(160),
    prompt: z.string().trim().max(1000).optional(),
    editableText: z.boolean().optional(),
  }).strict(),
]);
