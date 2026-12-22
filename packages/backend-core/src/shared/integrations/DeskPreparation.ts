import { z } from 'zod';

export const privateDeskProposal = z.object({
  kind: z.enum(['contact', 'draft', 'document']),
  title: z.string().trim().min(1).max(180).regex(/^[^\p{Cc}\p{Cf}\p{Cs}\uFFFE\uFFFF]+$/u),
  recipientName: z.string().trim().min(1).max(180).regex(/^[^\p{Cc}\p{Cf}\p{Cs}\uFFFE\uFFFF]+$/u).optional(),
  body: z.string().max(16000).regex(/^(?:[^\p{Cc}\p{Cs}\uFFFE\uFFFF\u202A-\u202E\u2066-\u2069]|[\n\r\t])*$/u).optional(),
  replyBody: z.string().max(16000).regex(/^(?:[^\p{Cc}\p{Cs}\uFFFE\uFFFF\u202A-\u202E\u2066-\u2069]|[\n\r\t])*$/u).optional(),
  replySubject: z.string().trim().min(1).max(180).regex(/^[^\p{Cc}\p{Cf}\p{Cs}\uFFFE\uFFFF]+$/u).optional(),
  format: z.enum(['text', 'markdown', 'docx']).optional(),
  email: z.email().max(254).optional(),
}).strict()
  .refine(value => value.kind === 'contact' || !!value.body?.trim())
  .refine(value => !value.recipientName || (value.kind === 'draft' && !value.email))
  .refine(value => value.replySubject === undefined && value.replyBody === undefined
    || (value.kind === 'document' && !!value.replySubject && !!value.replyBody?.trim()));

export interface DeskAttendee {
  id: string;
  version: string;
  email: string;
}

export interface DeskPreparation {
  resolveAttendees?(userId: string, names: string[]): Promise<DeskAttendee[]>;
  /** Check linked sources before acquiring the calendar lease. The returned check only reads local versions. */
  verifyAttendees?(userId: string, contacts: DeskAttendee[]): Promise<void | (() => Promise<void>)>;
  propose(userId: string, conversationId: string, draft: z.infer<typeof privateDeskProposal>): Promise<{ status: 'pending'; reviewId: string }>;
}
