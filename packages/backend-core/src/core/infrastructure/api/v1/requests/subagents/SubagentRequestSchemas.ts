import { z } from 'zod';
import { ContentItemSchema } from '../messages/ContentItemSchema.js';
import { isValidSubagentName, MAX_SUBAGENT_NAME_LENGTH } from '../../../../../domain/models/subagents/SubagentName.js';

export const SpawnSubagentRequestSchema = z.object({
  name: z.string().trim().min(1).max(MAX_SUBAGENT_NAME_LENGTH).refine(isValidSubagentName, 'Name must be a single line without control characters.'),
  task: z.string().trim().min(1).max(32_000),
  assistantId: z.uuid().optional(),
}).strict();

export const SubagentRunRequestSchema = z.object({
  parentRunId: z.uuid().optional(),
  content: z.array(ContentItemSchema).min(1).max(32),
}).strict();

export const SubagentListRequestSchema = z.object({
  cursor: z.string().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const SubagentIdempotencyKeySchema = z.string().trim().min(1).max(200);
