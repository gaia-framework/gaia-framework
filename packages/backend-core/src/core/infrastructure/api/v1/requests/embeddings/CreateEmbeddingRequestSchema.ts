import { z } from "zod";

export const CreateEmbeddingRequestSchema = z.object({
  text: z.string().min(1).max(1_000_000),
  sourceName: z.string().trim().min(1).max(255).optional(),
  profile: z.string().min(1).max(128).optional(),
  model: z.string().min(1).max(256).optional(),
  dimension: z.number().int().positive().max(16_384).optional(),
});
