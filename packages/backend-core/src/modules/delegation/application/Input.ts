import { z } from 'zod';
const label = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .regex(/^[^\r\n]+$/);
export const proposal = z.strictObject({
  changeLimit: z.int().min(0).max(16).optional(),
  objective: z.string().trim().min(1).max(500),
  steps: z.array(label).max(16).optional(),
  permission: z.enum(['track', 'prepare', 'review', 'selected', 'release']),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
  replaces: z.strictObject({ id: z.uuid(), revision: z.int().positive() }).optional(),
  projectId: z.uuid().optional(),
  assistantId: z.uuid().optional(),
  goalId: z.uuid().optional(),
});
export type Proposal = z.infer<typeof proposal>;
const mutation = { revision: z.int().positive(), requestId: z.uuid() };
export const policy = z.strictObject({
  frozen: z.boolean(),
  revision: z.int().nonnegative(),
  contextAllowed: z.boolean().optional(),
  ownerDailyLimit: z.int().min(0).max(1000).nullable().optional(),
});
export const accept = z.strictObject({ ...mutation, proposalId: z.uuid() });
export const command = z.strictObject({
  ...mutation,
  command: z.enum([
    'pause',
    'resume',
    'stop',
    'check',
    'confirm',
    'authorize',
    'approve',
    'reject',
    'acknowledge',
    'audit',
    'wrong_result',
    'already_resolved',
    'bad_timing',
    'wrong_context',
  ]),
});
export const page = z.strictObject({
  section: z.enum(['now', 'monitoring', 'history']).optional(),
  cursor: z.string().min(1).max(800).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export const handoff = z.strictObject({ assignmentId: z.uuid() });
export const claim = z.strictObject({ code: z.string().trim().min(6).max(80) });
