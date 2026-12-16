import { z } from 'zod';

const id = z.uuid();
const count = z.int().nonnegative();
const title = z.string().trim().min(1).max(200);
const line = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/^[^\r\n]+$/);
const steps = z.array(line).min(1).max(16);
const instant = z.iso.datetime({ offset: true });
const alerts = z.enum(['inbox', 'important', 'all']);
export const scope = z.strictObject({ projectId: id.optional(), assistantId: id.optional() });
export type Destination = z.infer<typeof scope>;
const base = { ...scope.shape, revision: count };
const ref = { assignmentId: id, assignmentRevision: z.int().positive() };
const plan = { ...base, action: z.literal('plan') };
export const change = z.union([
  z.strictObject({ ...base, action: z.literal('seen'), asOf: instant }),
  z.strictObject({ ...base, action: z.literal('settings'), alerts, learning: z.boolean() }),
  z.strictObject({
    ...base,
    action: z.literal('objective'),
    title,
    milestones: z.array(line).min(1).max(50),
    targetAt: instant.optional(),
  }),
  z.strictObject({
    ...base,
    action: z.enum(['pause', 'resume', 'finish', 'deleteGoal', 'advance']),
    goalId: id,
  }),
  z.strictObject({ ...base, action: z.literal('routine'), title, ...ref }),
  z.strictObject({ ...base, action: z.literal('deleteRoutine'), routineId: id }),
  z.strictObject({ ...base, action: z.literal('forget'), lessonId: id }),
  z.strictObject({ ...plan, objective: z.string().trim().min(1).max(500), milestones: steps.optional() }),
  z.strictObject({ ...plan, goalId: id }),
  z.strictObject({ ...plan, routineId: id }),
  z.strictObject({ ...plan, ...ref }),
  z.strictObject({ ...base, action: z.literal('propose'), planId: id, steps, title }),
  z.strictObject({ ...base, action: z.literal('discard'), planId: id }),
]);
export type Change = z.infer<typeof change>;
const text = z.string();
const strings = z.array(text);
const goal = z.object({
  id,
  title,
  milestones: strings,
  completed: count,
  targetAt: instant.optional(),
  status: z.enum(['active', 'paused', 'completed']),
  assignmentIds: z.array(id),
  next: text.optional(),
});
const draft = z.object({
  id,
  title,
  steps: strings,
  explanation: strings,
  preserved: strings,
  removed: strings,
  permission: z.enum(['review', 'track', 'prepare']),
  goalId: id.optional(),
  sourceId: id.optional(),
  revision: count.optional(),
  changeLimit: count.optional(),
});
const suggestion = z.object({ title: text, detail: text, assignmentId: id });
export const state = z.object({
  revision: count,
  asOf: instant,
  since: instant.optional(),
  partial: strings,
  total: count,
  items: z.array(
    z.object({
      id: text,
      source: text,
      sourceId: text,
      title: text,
      detail: text,
      status: text,
      updatedAt: instant,
      reason: text,
      needsYou: z.boolean(),
      conversationId: text.optional(),
    }),
  ),
  alerts,
  learning: z.boolean(),
  goals: z.array(goal),
  routines: z.array(z.object({ id, title, steps: strings, uses: count })),
  lessons: z.array(suggestion.extend({ id, createdAt: instant })),
  suggestions: z.array(suggestion),
  plan: draft.optional(),
  proposalId: id.optional(),
});
export type State = z.infer<typeof state>;
export type Draft = z.infer<typeof draft>;
export type Objective = z.infer<typeof goal>;
export type PlanRequest = Extract<Change, { action: 'plan' }>;
