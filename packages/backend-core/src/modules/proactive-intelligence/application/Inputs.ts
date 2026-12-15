import { z } from 'zod';
import { policy } from './reliability/Contract.js';
import { categories, feedbackActions } from '../domain/Insight.js';

const identifier = z.string().trim().min(1).max(160);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const revision = z.number().int().nonnegative();
export const scope = z.strictObject({ projectId: identifier.optional(), assistantId: identifier.optional() });
export const page = scope.extend({
  after: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  history: z.enum(['true', 'false']).optional(),
});
export const preferences = z.strictObject({
  reliability: policy.optional(),
  revision,
  enabled: z.boolean(),
  paused: z.boolean(),
  shadow: z.boolean().optional(),
  respectAvailability: z.boolean().optional(),
  focusUntil: z.iso.datetime({ offset: true }).nullable().optional(),
  reflectOnFeedback: z.boolean().optional(),
  level: z.enum(['minimal', 'balanced', 'proactive', 'custom']),
  categories: z.array(z.enum(categories)).max(categories.length),
  sources: z.array(identifier).max(100),
  timeZone: z
    .string()
    .min(1)
    .max(80)
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }),
  quietStart: clock,
  quietEnd: clock,
  dailyLimit: z.number().int().min(0).max(100),
  dailyModelLimit: z.number().int().min(0).max(1000).optional(),
  briefingTime: clock.nullable(),
  voice: z.boolean(),
  personalize: z.boolean(),
  model: z.boolean(),
  investigate: z.boolean(),
  semantic: z.boolean().optional(),
  clarifyDates: z.boolean().optional(),
  toast: z.boolean(),
  push: z.boolean(),
});
export const update = preferences.partial().required({ revision: true });
export const feedback = z.strictObject({
  revision,
  action: z.enum(feedbackActions),
  until: z.iso.datetime({ offset: true }).optional(),
});
export const insightActions = [
  'draft',
  'investigate',
  'delegate_checklist',
  'allow_checklist_refresh',
  'review_checklist',
  'revoke_checklist_refresh',
  'allow_report_refresh',
  'review_report',
  'revoke_report_refresh',
  'create_reminder',
  'create_watcher',
  'create_workflow_draft',
] as const;
export const preview = z.strictObject({
  revision,
  action: z.enum(insightActions),
  reminderTiming: z.enum(['deadline', 'before_15m', 'before_1h', 'morning', 'custom', 'in_1h']).optional(),
  remindAt: z.iso.datetime({ offset: true }).optional(),
});
export const confirm = z.strictObject({ revision, previewId: z.uuid() });
export const voice = z.strictObject({ conversationId: identifier, sessionId: identifier });
export type Page = z.infer<typeof page>;
export const acknowledge = scope.extend({ checkpoint: z.string().regex(/^[a-f0-9]{64}$/) });
export const quietRequest = scope.extend({
  preview: preferences
    .pick({
      level: true,
      quietStart: true,
      quietEnd: true,
      dailyLimit: true,
      toast: true,
      push: true,
      voice: true,
    })
    .partial()
    .optional(),
});
export type QuietRequest = z.infer<typeof quietRequest>;
export const sourceFilter = z.object({ destinationsOnly: z.enum(['true', 'false']).optional() });
export const historyPreview = scope.extend({ revision });
export const historyImport = historyPreview.extend({
  previewId: z.uuid(),
  ids: z.array(z.string().min(1).max(64)).min(1).max(50),
});
