import { z } from "zod";

export const UpdateConversationRecallPreferenceRequestSchema = z.object({
  enabled: z.boolean(),
}).strict();

