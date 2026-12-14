import { z } from 'zod';
import { scope } from '../Inputs.js';
const state = z.enum(['active', 'paused', 'completed']);
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/\p{Cc}/u.test(value), 'Use a single line without control characters.');
const step = z.strictObject({ label: text(180), done: z.boolean() });
const choices = z.strictObject({
  rememberFeedback: z.boolean(),
  smartCatchUp: z.boolean(),
  backgroundInvestigations: z.boolean(),
  reviewBehavior: z.boolean(),
});
const base = scope.extend({ revision: z.number().int().nonnegative() });
export const command = z.discriminatedUnion('action', [
  base.extend({ action: z.literal('settings'), ...choices.partial().shape }),
  base.extend({
    action: z.literal('save_goal'),
    id: z.uuid().optional(),
    title: text(100),
    state,
    steps: z.array(step).min(1).max(10),
  }),
  base.extend({ action: z.literal('delete_goal'), id: z.uuid() }),
  base.extend({ action: z.literal('reset'), id: z.uuid().optional() }),
]);
export type Command = z.infer<typeof command>;
export const continuityResponse = choices
  .extend({
    revision: z.number().int(),
    goals: z.array(
      z.strictObject({
        id: z.uuid(),
        title: z.string(),
        state,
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
    reflections: z.array(z.string()),
  })
  .meta({ id: 'InsightContinuity' });
