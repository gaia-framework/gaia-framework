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

export const layerDocumentRequest = z.object({ sourceMediaId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) }).strict();
