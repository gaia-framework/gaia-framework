import { z } from "zod";
import { ToolReferenceSchema } from "../chat/ToolReferenceSchema.js";

export const CreateAssistantRequestSchema = z.object({
  voiceDelegationMode: z.enum(['client', 'responses']).optional(),
  delegation: z.object({
      enabled: z.boolean(),
      mode: z.enum(['standard', 'team']).optional(),
      teamId: z.uuid().optional(),
    }).strict().optional(),
  name: z.string(),
  description: z.string(),
  model: z.string(),
  instructions: z.string().trim().min(1),
  tools: z.array(ToolReferenceSchema).optional(),
}).strict();
