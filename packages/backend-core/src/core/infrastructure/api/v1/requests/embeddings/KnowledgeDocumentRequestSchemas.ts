import { z } from 'zod';
import { KnowledgeImportQuerySchema } from './KnowledgeImportRequestSchemas.js';

export const KnowledgeDocumentUploadSchema = z.object({ requestId: z.uuid().optional(), projectId: z.uuid().optional() }).strict();

export const KnowledgeDocumentQuerySchema = KnowledgeImportQuerySchema.extend({
  projectId: z.union([z.uuid(), z.literal('personal')]).transform(value => value === 'personal' ? null : value).optional(),
});
