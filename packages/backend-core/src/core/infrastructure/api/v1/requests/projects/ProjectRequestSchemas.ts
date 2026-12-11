import { z } from 'zod';
import { describeTrimmedNonblankText } from '../../../../../../shared/http/openapi/normalizedTextHttpSchema.js';

export const ProjectIdSchema = z.uuid();
const name = describeTrimmedNonblankText(z.string().trim().min(1).max(120));
const instructions = z.string().max(32_768);

export const CreateProjectSchema = z
  .object({ name, defaultAssistantId: z.uuid().optional(), instructions: instructions.default(''), memoryMode: z.enum(['default', 'project-only']).default('default') })
  .strict();
export const UpdateProjectSchema = z
  .object({
    name: name.optional(),
    defaultAssistantId: z.uuid().nullable().optional(),
    pinned: z.boolean().optional(),
    instructions: instructions.optional(),
    memoryMode: z.literal('project-only').optional(),
    expectedRevision: z.number().int().positive(),
  })
  .strict()
  .refine(
    (value) => value.name !== undefined || value.instructions !== undefined || value.pinned !== undefined || value.defaultAssistantId !== undefined || value.memoryMode !== undefined,
    'Provide a change',
  )
  .meta({ minProperties: 2 });
export const MoveProjectConversationSchema = z
  .object({ projectId: ProjectIdSchema.nullable() })
  .strict();

export const MoveProjectResourceSchema = z.object({ projectId: z.uuid().nullable() }).strict();
