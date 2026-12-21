import { z } from 'zod';

export { deskId, deskInput, deskMessageLink, deskSearch, deskPrepare } from '../../../../../shared/integrations/DeskSchemas.js';

const revision = z.number().int().positive();
export const deskDraftCheck = z.object({}).strict();

export const deskDecision = z.object({
  decision: z.enum(['approve', 'cancel']),
  revision,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  reviewVersion: z.literal(1),
}).strict();
