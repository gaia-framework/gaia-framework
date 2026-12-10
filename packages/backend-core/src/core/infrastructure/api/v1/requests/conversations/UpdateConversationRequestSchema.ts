import { z } from "zod";

export const UpdateConversationRequestSchema = z.object({
  fresh: z.boolean().optional().describe('Omit to preserve the chat setting. Turning Fresh off allows recall to index this transcript again.'),
  delegation: z.object({ enabled: z.boolean() }).strict().nullable().optional(),
  title: z.string().optional(),
  instructions: z.string().nullable().optional(),
  model: z.string().optional(),
});
