import { z } from "zod";
import { imageOutputOptionsSchema } from './ImageOutputOptionsSchema.js';

export const ImageGenerationRequestSchema = z.object({
  ...imageOutputOptionsSchema,
  prompt: z.string(),
  model: z.string().optional(),
  numberOfImages: z.number().int().min(1).max(10).optional(),
  size: z.string().max(32).optional(),
});
