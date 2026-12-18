import { z } from 'zod';
import { relationTypes } from '../../domain/continuity/Continuity.js';
import { clockPattern, validSchedule } from '../../domain/reliability/WorkSchedule.js';
import { savedZone, scope, timeZone } from '../Inputs.js';
const state = z.enum(['active', 'paused', 'completed']);
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/\p{Cc}/u.test(value), 'Use a single line without control characters.');
const estimate = z.number().int().min(1).max(4800);
const step = z.strictObject({ label: text(180), done: z.boolean(), minutes: estimate.optional() });
const lengthChoice = z.enum(['brief', 'detailed']);
const shiftTime = z.string().regex(clockPattern);
const workSchedule = z
  .array(
    z.strictObject({
      day: z.number().int().min(1).max(7),
      start: shiftTime,
      end: shiftTime,
    }),
  )
  .min(1)
  .max(7)
  .refine(validSchedule, 'Choose distinct days and non-overlapping working hours.')
  .describe(
    'Account planning hours in the Insights time zone. One shift per selected ISO weekday (Monday 1 to Sunday 7). An earlier end is the next day. Empty shifts and overlap, including across weeks, are invalid.',
  );
const count = z.number().int().nonnegative();
const evaluation = z.strictObject({
  days: count,
  helpful: count,
  inaccurate: count,
  mistimed: count,
  missed: count,
  dismissed: count,
  previousHelpful: count,
  previousRated: count,
  rated: count,
  summary: z.string(),
  advice: z.string(),
});
export const outlook = z.strictObject({
  status: z.enum(['on_track', 'at_risk', 'behind', 'uncertain']),
  summary: z.string(),
  targetAt: z.iso.datetime().optional(),
  startBy: z.iso.datetime().optional(),
  milestones: z.array(
    z.strictObject({
      label: z.string(),
      minutes: estimate,
      startAt: z.iso.datetime().optional(),
      finishAt: z.iso.datetime().optional(),
    }),
  ),
  facts: z.array(z.string()),
  risks: z.array(z.string()),
  next: z.string(),
  evidenceIds: z.array(z.uuid()),
});
const choices = z.strictObject({
  rememberFeedback: z.boolean(),
  smartCatchUp: z.boolean(),
  backgroundInvestigations: z.boolean(),
  reviewBehavior: z.boolean(),
});
const limit = z.number().int().min(0).max(12);
const relation = z
  .enum(relationTypes)
  .describe('Relationship to this goal. A label alone never proves completion or grants authority.');
const itemRevision = z.number().int().positive();
const situation = z.strictObject({
  id: z.uuid(),
  title: z.string(),
  summary: z.string(),
  updatedAt: z.iso.datetime(),
  outlook: outlook.optional(),
  plan: z.string().optional(),
  investigation: z.string().optional(),
  linkReview: z
    .strictObject({
      verified: count,
      confirmed: count,
      suggested: count,
      needsReview: count,
      excluded: count,
    })
    .optional(),
  links: z.array(
    z.strictObject({
      itemId: z.uuid(),
      title: z.string(),
      reason: z.string(),
      relation: relation.optional(),
      itemRevision: itemRevision.optional(),
      needsReview: z
        .boolean()
        .optional()
        .describe('The reviewed evidence changed. This link is suspended until confirmed again.'),
      relationship: z.enum(['verified', 'confirmed', 'suggested', 'excluded', 'available']),
    }),
  ),
  history: z.array(z.strictObject({ at: z.iso.datetime(), detail: z.string() })),
});
const base = scope.extend({ revision: z.number().int().nonnegative() });
export const command = z.discriminatedUnion('action', [
  base.extend({
    action: z.literal('settings'),
    ...choices.partial().shape,
    timeZone: timeZone.optional(),
    workSchedule: workSchedule.optional(),
    spokenBriefings: z.boolean().optional(),
    briefingLength: lengthChoice.optional(),
    investigationLimit: limit.optional(),
  }),
  base
    .extend({
      action: z.literal('situation_link'),
      id: z.uuid(),
      itemId: z.uuid(),
      decision: z.enum(['confirm', 'exclude', 'restore']),
      relation: relation.optional(),
      itemRevision: itemRevision.optional(),
    })
    .refine(
      (link) => !link.relation || (link.decision === 'confirm' && link.itemRevision !== undefined),
      'Choose a relationship only when confirming a specific update revision.',
    ),
  base.extend({
    action: z.literal('save_goal'),
    id: z.uuid().optional(),
    title: text(100),
    state,
    targetAt: z.iso.datetime().nullable().optional(),
    steps: z
      .array(step.extend({ minutes: estimate.nullable().optional() }))
      .min(1)
      .max(10),
  }),
  base.extend({
    action: z.enum(['accept_suggestion', 'dismiss_suggestion']),
    id: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  base.extend({ action: z.literal('delete_goal'), id: z.uuid() }),
  base.extend({ action: z.literal('reset'), id: z.uuid().optional() }),
]);
export type Command = z.infer<typeof command>;
export const continuityResponse = choices
  .extend({
    revision: z.number().int(),
    contextualPlanning: z.boolean().optional(),
    evaluation: evaluation.optional(),
    timeZone: savedZone.optional(),
    workSchedule: workSchedule.optional(),
    spokenBriefings: z.boolean().optional(),
    briefingLength: lengthChoice.optional(),
    investigationLimit: limit.optional(),
    situations: z.array(situation).optional(),
    goals: z.array(
      z.strictObject({
        id: z.uuid(),
        title: z.string(),
        state,
        targetAt: z.iso.datetime().optional(),
        steps: z.array(step.extend({ detail: z.string() })),
        matches: z.array(z.uuid()),
      }),
    ),
    signals: z.array(
      z.strictObject({ id: z.uuid(), kind: z.string(), reason: z.string(), expiresAt: z.iso.datetime() }),
    ),
    groups: z.array(
      z.strictObject({
        title: z.string(),
        summary: z.string(),
        itemIds: z.array(z.uuid()),
        urgent: z.boolean(),
      }),
    ),
    suggestions: z
      .array(
        z.strictObject({
          id: z.string(),
          text: z.string(),
          question: z.boolean().optional(),
          evidence: z.string().optional(),
          undo: z.boolean().optional(),
          effect: z.enum(['briefing', 'channels']).optional(),
        }),
      )
      .optional(),
    reflections: z.array(z.string()),
  })
  .meta({ id: 'InsightContinuity' });
