import { z } from "zod";

export const UpdateConversationRequestSchema = z.object({
  workUpdates: z.enum(['inherit', 'on_request']).optional().describe('Only on request suppresses unsolicited work updates in this chat. Fresh always wins.'),
  fresh: z.boolean().optional().describe('Omit to preserve the chat setting. Turning Fresh off allows recall to index this transcript again.'),
  delegation: z.object({
      enabled: z.boolean(),
      mode: z.enum(['standard', 'team']).optional(),
      teamId: z.uuid().optional(),
    }).strict().nullable().optional(),
  title: z.string().optional(),
  instructions: z.string().nullable().optional(),
  model: z.string().optional(),
});
