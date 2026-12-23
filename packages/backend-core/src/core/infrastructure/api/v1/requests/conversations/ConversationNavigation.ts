import { z } from 'zod';

export const ConversationPinRequest = z.object({
  pinned: z.boolean(),
  pinRevision: z.number().int().nonnegative().max(2147483646),
  clientMutationId: z.string().trim().min(1).max(128).optional(),
}).strict();

const id = z.string().min(1).max(160);
export const MessagePageRequest = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.string().min(1).max(2048).optional(),
  after: z.string().min(1).max(2048).optional(),
  aroundMessageId: id.optional(),
  sourceConversationId: id.optional(),
  answerMessageId: id.optional(),
  includeIntermediate: z.enum(['true', 'false']).optional(),
}).strict().refine(q => [q.before, q.after, q.aroundMessageId].filter(Boolean).length <= 1)
  .refine(q => !q.sourceConversationId && !q.answerMessageId || !!(q.aroundMessageId && q.sourceConversationId && q.answerMessageId));
