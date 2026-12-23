import { z } from 'zod';
import { ToolReferenceSchema } from '../chat/ToolReferenceSchema.js';

export const UpdateAssistantRequestSchema = z.object({
  voiceDelegationMode: z.enum(['client', 'responses']).nullable().optional(),
  delegation: z.object({
      enabled: z.boolean(),
      mode: z.enum(['standard', 'team']).optional(),
      teamId: z.uuid().optional(),
    }).strict().optional(),
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  model: z.string().min(1).optional(),
  instructions: z.string().trim().min(1).optional(),
  tools: z.array(ToolReferenceSchema).nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
  message: 'At least one Assistant field is required',
});
