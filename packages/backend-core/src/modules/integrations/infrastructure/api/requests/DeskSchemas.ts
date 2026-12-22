import { z } from 'zod';
import { deskPrepare as preparation } from '../../../../../shared/integrations/DeskSchemas.js';

export { deskId, deskInput, deskMessageLink, deskSearch } from '../../../../../shared/integrations/DeskSchemas.js';

// A browser can share its session with another tab. Keep this precondition
// outside the input accepted by the assistant, persisted or used for approval.
export const deskPrepare = preparation.extend({ expectedOwnerId: z.string().min(1).max(255).optional() });

const revision = z.number().int().positive();
export const deskDraftCheck = z.object({}).strict();

export const deskDecision = z.object({
  decision: z.enum(['approve', 'cancel']),
  revision,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  reviewVersion: z.literal(1),
}).strict();
