import { z } from "zod";

export const CreateApiKeyRequestSchema = z.object({
  userId: z.string(),
  name: z.string(),
});