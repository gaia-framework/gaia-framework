import { z } from 'zod';
import { categories } from '../../domain/Insight.js';
import { levels, outcomes } from '../../domain/reliability/Policy.js';
const flag = z.boolean();
const number = (max: number, min = 0) => z.number().int().min(min).max(max);
const keys = z.array(z.string().trim().min(1).max(160)).max(100);
export const policy = z
  .strictObject({
    priorities: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(140)
          .refine((s) => !/[\p{Cc}]/u.test(s)),
      )
      .max(10),
    reserve: number(10),
    bypassCooldown: flag,
    allowBusy: flag,
    criticalQuiet: flag,
    criticalCategories: z.array(z.enum(categories)).max(categories.length),
    criticalSources: keys,
    alertProjects: keys,
    autoReminders: flag,
    leadMinutes: number(1440),
    retryMinutes: number(120),
    retryLimit: number(3),
    planning: flag,
    effortMinutes: number(480, 1),
    travelMinutes: number(240),
    discoverDependencies: flag,
    learnOutcomes: flag,
    learnBehavior: flag
      .optional()
      .describe('Opt in to scoped action patterns for up to 30 days. Requires personalization.'),
    predictiveAlerts: flag
      .optional()
      .describe('Reserve alert capacity for upcoming work windows. Requires planning.'),
  })
  .refine((v) => !v.retryLimit || v.retryMinutes >= 5, 'Choose at least five minutes between follow-ups.');
export const reaction = z
  .strictObject({
    revision: z.number().int().nonnegative(),
    action: z.enum(['acknowledge', 'received', 'protect', 'unprotect', 'clear_outcome', ...outcomes]),
    notificationId: z.uuid().optional(),
  })
  .refine((v) => v.action !== 'received' || !!v.notificationId, 'Notification ID required');
export type Reaction = z.infer<typeof reaction>;
export const alertFields = {
  planningNote: z.string().optional(),
  priority: z.enum(levels).optional(),
  delivery: z
    .object({
      stage: z.string(),
      attempts: number(1000000),
      acknowledged: flag,
      protected: flag,
      canProtect: flag,
      notificationId: z.uuid().optional(),
      outcome: z.enum(outcomes).optional(),
      events: z.array(z.object({ stage: z.string(), at: z.iso.datetime(), detail: z.string() })),
    })
    .optional(),
};
