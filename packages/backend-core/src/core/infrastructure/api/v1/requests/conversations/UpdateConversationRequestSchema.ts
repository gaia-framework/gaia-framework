import { z } from "zod";

export const UpdateConversationRequestSchema = z.object({
  delegation: z.object({ enabled: z.boolean() }).strict().nullable().optional(),
  title: z.string().optional(),
  instructions: z.string().nullable().optional(),
  model: z.string().optional(),
});
