import { z } from "zod";

export const CreateConversationRequestSchema = z.object({
  workUpdates: z.enum(['inherit', 'on_request']).optional().describe('Only on request suppresses unsolicited work updates in this chat. Fresh always wins.'),
  fresh: z.boolean().optional().describe('Omit to use the authenticated owner’s default for new chats. True disables memory for this conversation.'),
  delegation: z.object({
      enabled: z.boolean(),
      mode: z.enum(['standard', 'team']).optional(),
      teamId: z.uuid().optional(),
    }).strict().optional(),
  projectId: z.uuid().nullable().optional(),
  assistantId: z.string().nullable().optional().describe('Omit to use the project default Assistant and its model when configured. An empty string also uses this default. Null creates a chat without an Assistant. An explicit Assistant uses the supplied model.'),
  userId: z.string(),
  model: z.string(),
  title: z.string(),
  settings: z.any().optional(),
  instructions: z.string().optional(),
  source: z.string().optional(),
  sourceConversationId: z.string().optional(),
});
