import { z } from "zod";

export const FindSimilarEmbeddingsRequestSchema = z.object({
  query: z.string().min(1).max(100_000),
  k: z.number().int().min(1).max(100).default(5),
  profile: z.string().min(1).max(128).optional(),
  model: z.string().min(1).max(256).optional(),
  dimension: z.number().int().positive().max(16_384).optional(),
});
