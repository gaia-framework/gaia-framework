import { z } from 'zod';

const line = z.string().trim().min(1).max(200).regex(/^[^\p{Cc}\p{Cf}\p{Cs}\uFFFE\uFFFF]+$/u);
const ref = z.string().min(1).max(512).regex(/^[A-Za-z0-9_=+@.~!-]+$/).refine(id => id !== '.' && id !== '..');
const addresses = z.array(z.email().max(254)).max(25);
const revision = z.number().int().positive();
const provider = z.enum(['google', 'microsoft']);
export const deskId = z.uuid();

export const deskDraftCheck = z.object({}).strict();

export const deskSearch = z.object({
  provider,
  providerAccountId: line,
  source: z.enum(['contacts', 'mail', 'files', 'destinations']),
  query: z.string().trim().max(200).regex(/^[^\p{Cc}\p{Cf}\p{Cs}\uFFFE\uFFFF]*$/u),
}).strict();

export const deskInput = z.object({
  kind: z.enum(['contact', 'draft', 'send', 'organize', 'document', 'folder', 'rename', 'copy', 'move',
    'edit', 'compare', 'summary']),
  provider: z.enum(['local', 'google', 'microsoft']),
  providerAccountId: line.optional(),
  title: line,
  body: z.string().max(32000).regex(/^(?:[^\p{Cc}\p{Cs}\uFFFE\uFFFF\u202A-\u202E\u2066-\u2069]|[\n\r\t])*$/u).optional(),
  replyBody: z.string().max(32000).regex(/^(?:[^\p{Cc}\p{Cs}\uFFFE\uFFFF\u202A-\u202E\u2066-\u2069]|[\n\r\t])*$/u).optional(),
  email: z.email().max(254).optional(),
  phone: line.optional(),
  alias: line.optional(),
  otherEmails: z.array(z.email().max(254)).min(1).max(9).optional(),
  importantDate: z.iso.date().optional(),
  relationship: line.optional(),
  sourceDocumentId: deskId.optional(),
  replySubject: line.optional(),
  to: addresses.optional(),
  cc: addresses.optional(),
  bcc: addresses.optional(),
  resourceId: ref.optional(),
  version: z.string().min(1).max(1024).regex(/^[^\p{Cc}\p{Cf}\p{Cs}\uFFFE\uFFFF]+$/u).optional(),
  destinationId: ref.optional(),
  ids: z.array(ref).min(1).max(10).optional(),
  action: z.enum(['archive', 'read', 'unread', 'label', 'unlabel', 'move']).optional(),
  format: z.enum(['text', 'markdown', 'docx', 'googleDoc']).optional(),
  attachmentId: deskId.optional(),
  recipientSources: z.array(z.object({
    provider: z.enum(['local', 'google', 'microsoft']),
    providerAccountId: line.optional(),
    id: ref,
    version: z.string().min(1).max(1024).regex(/^[^\p{Cc}\p{Cf}\p{Cs}\uFFFE\uFFFF]+$/u),
    email: z.email().max(254),
  }).strict()).max(25).optional(),
}).strict();

export const deskPrepare = deskInput.extend({ id: deskId.optional(), revision: revision.optional() });

export const deskDecision = z.object({
  decision: z.enum(['approve', 'cancel']),
  revision,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  reviewVersion: z.literal(1),
}).strict();
