import { z } from "zod";

export const PromptSchema = z.object({
  id: z.string(),
  variables: z.record(z.string(), z.string()).optional(),
});