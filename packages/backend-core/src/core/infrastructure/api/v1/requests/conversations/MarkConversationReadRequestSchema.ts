import { z } from "zod";

export const MarkConversationReadRequestSchema = z.object({
  readThroughSequence: z.number().int().positive().optional(),
});