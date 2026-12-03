import { z } from 'zod';

export const KnowledgeImportQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const KnowledgeImportIdSchema = z.object({
  id: z.uuid(),
});
