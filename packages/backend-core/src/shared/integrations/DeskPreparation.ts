import { z } from 'zod';

export const privateDeskProposal = z.object({
  kind: z.enum(['contact', 'draft', 'document']),
  title: z.string().trim().min(1).max(180).regex(/^[^\p{Cc}\p{Cf}\p{Cs}\uFFFE\uFFFF]+$/u),
  body: z.string().max(16000).regex(/^(?:[^\p{Cc}\p{Cs}\uFFFE\uFFFF\u202A-\u202E\u2066-\u2069]|[\n\r\t])*$/u).optional(),
  format: z.enum(['text', 'markdown', 'docx']).optional(),
  email: z.email().max(254).optional(),
}).strict();

export interface DeskPreparation {
  propose(userId: string, conversationId: string, draft: z.infer<typeof privateDeskProposal>): Promise<{ status: 'pending'; reviewId: string }>;
}
