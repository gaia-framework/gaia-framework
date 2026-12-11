import { z } from 'zod';
import { identityModes, journalKinds } from '../../../../../domain/models/identity/AdaptiveIdentity.js';

export const modeChange = z
  .object({
    mode: z.enum(identityModes),
    revision: z.number().int().nonnegative(),
  })
  .strict();
const voiceRoute = z.object({
  profile: z.boolean(),
  selfMemoryTools: z.boolean(),
  learnsFromFinalSpeech: z.boolean(),
});
export const identitySettings = modeChange.extend({
  voiceRoutes: z.object({ managed: voiceRoute, gateway: voiceRoute, direct: voiceRoute }),
  available: z.boolean(),
  learningAvailable: z.boolean(),
  conversationLearningEnabled: z.boolean(),
  historyEnabled: z.boolean(),
  reflectionConfigured: z.boolean(),
  shadow: z.boolean(),
  worker: z.object({
    status: z.enum(['running', 'stale', 'unavailable']),
    lastSeenAt: z.iso.datetime().nullable(),
    oldestPendingAgeMs: z.number().int().nonnegative().nullable(),
  }),
});
export const journalImpact = z.object({
  entries: z.number().int().nonnegative(),
  affectedTendenciesTruncated: z.boolean(),
  affectedTendencies: z.array(z.object({ id: z.uuid(), content: z.string() })).max(12),
  derivedEntries: z.number().int().nonnegative(),
  sharedLessons: z.number().int().nonnegative(),
});
export const journalAuthor = z.enum(['identity', 'owner', 'shared']);
export const journalDate = z.iso.datetime({ offset: true });

export const journalQuery = z
  .object({
    kind: z.enum(journalKinds).optional(),
    query: z.string().trim().max(256).optional(),
    author: journalAuthor.optional(),
    from: journalDate.optional(),
    to: journalDate.optional(),
    status: z.enum(['active', 'retired']).optional(),
    projectId: z.union([z.uuid(), z.literal('personal')]).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    cursor: z.string().max(80).optional(),
  })
  .strict();
export const journalEdit = z
  .object({
    revision: z.number().int().positive(),
    content: z.string().trim().min(1).max(800).optional(),
    pinned: z.boolean().optional(),
    retired: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) => value.content !== undefined || value.pinned !== undefined || value.retired !== undefined,
  );
export const journalEntry = z
  .object({
    id: z.uuid(),
    kind: z.enum(journalKinds),
    content: z.string(),
    projectId: z.string().nullable(),
    conversationId: z.string(),
    messageId: z.string(),
    evidence: z.string(),
    occurredAt: z.iso.datetime(),
    recordedAt: z.iso.datetime(),
    revision: z.number().int(),
    pinned: z.boolean(),
    retired: z.boolean(),
    author: journalAuthor,
  })
  .meta({ id: 'AdaptiveJournalEntry' });
export const journalPage = z.object({ entries: z.array(journalEntry), nextCursor: z.string().optional() });

export const profileChanges = z.object({
  entries: z.array(
    journalEntry.extend({ previousContent: z.string().optional(), causeEntryId: z.uuid().optional() }),
  ),
  nextCursor: z.string().optional(),
});

export const journalDetail = z.object({
  entry: journalEntry,
  related: z.array(
    z.object({
      relation: z.enum(['derived_from', 'contradicts', 'supersedes', 'same_experience', 'supports']),
      entry: journalEntry,
    }),
  ),
  actions: z.array(z.object({ functionName: z.string(), status: z.string() })),
});
export const destination = z.object({ projectId: z.uuid().nullable() }).strict();
