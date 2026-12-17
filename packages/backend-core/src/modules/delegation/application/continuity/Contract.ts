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
const version = z.int().positive();
const planning = {
  suggestPlans: z.boolean(),
  autoReplan: z.boolean(),
  suggestRoutines: z.boolean(),
  maxReplans: count.max(10),
};
export const inputs = z.record(
  z.string().regex(/^p[1-9]\d{0,2}$/),
  z
    .string()
    .trim()
    .max(160)
    .regex(/^[^\r\n]*$/),
);
const routine = { routineId: id, version };
const base = { ...scope.shape, revision: count };
const ref = { assignmentId: id, assignmentRevision: z.int().positive() };
const plan = { ...base, action: z.literal('plan') };
// Preserve the original strict request variants for existing clients. Each extension
// requires its distinguishing field so that the wire formats remain unambiguous.
const objectiveRequest = z.strictObject({
  ...base,
  action: z.literal('objective'),
  title,
  milestones: z.array(line).min(1).max(50),
  targetAt: instant.optional(),
});
const routinePlan = z.strictObject({ ...plan, routineId: id });
export const adviceRequest = z.union([
  z.strictObject({ ...base, routineId: id }),
  z.strictObject({ ...base, assignmentId: id }),
  z.strictObject({ ...base, steps, planId: id.optional() }),
]);
export type AdviceRequest = z.infer<typeof adviceRequest>;
export const adviceResponse = z.strictObject({
  revision: count,
  advice: z.strictObject({
    id,
    title: z.string(),
    detail: z.string(),
    check: line.optional(),
    examples: z.array(z.strictObject({ assignmentId: id, title: z.string() })),
  }).optional(),
});

export const change = z.union([
  z.strictObject({ ...base, action: z.literal('planning'), ...planning }),
  z.strictObject({
    ...base,
    action: z.literal('editRoutine'),
    ...routine,
    title,
    defaults: inputs,
    enabled: z.boolean(),
  }),
  z.strictObject({ ...base, action: z.literal('restoreRoutine'), ...routine, restoreVersion: version }),
  z.strictObject({ ...base, action: z.literal('seen'), asOf: instant }),
  z.strictObject({ ...base, action: z.literal('settings'), alerts, learning: z.boolean() }),
  objectiveRequest,
  objectiveRequest.extend({ insightGoalId: id }),
  z.strictObject({
    ...base,
    action: z.enum(['pause', 'resume', 'finish', 'deleteGoal', 'advance']),
    goalId: id,
  }),
  z.strictObject({ ...base, action: z.literal('routine'), title, ...ref }),
  z.strictObject({ ...base, action: z.literal('deleteRoutine'), routineId: id }),
  z.strictObject({ ...base, action: z.literal('dismissAdvice'), adviceId: id }),
  z.strictObject({ ...base, action: z.literal('forget'), lessonId: id }),
  z.strictObject({ ...plan, objective: z.string().trim().min(1).max(500), milestones: steps.optional() }),
  z.strictObject({ ...plan, goalId: id }),
  routinePlan,
  routinePlan.extend({ inputs }),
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
  insightGoalId: id.optional(),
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
const parameter = z.object({ key: text, label: text, kind: text, value: text.optional() });
const revisionSummary = z.object({
  version,
  title: text,
  enabled: z.boolean().optional(),
  parameters: z.array(parameter).optional(),
});
const execution = z.object({
  assignmentId: id,
  version,
  title: text,
  status: text,
  updatedAt: instant,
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
  contextualAdvice: z.boolean().optional(),
  learning: z.boolean(),
  goals: z.array(goal),
  planning: z.object({ ...planning, limit: count }).optional(),
  reliability: z
    .object({
      verified: count,
      confirmed: count,
      uncertain: count,
      failed: count,
      corrected: count,
      reversed: count,
    })
    .optional(),
  linkableGoals: z.array(z.object({ id, title: text })).optional(),
  recommendations: z.array(z.object({ ...ref, title: text, reason: text })).optional(),
  routines: z.array(
    z.object({
      id,
      title,
      steps: strings,
      uses: count,
      version: version.optional(),
      enabled: z.boolean().optional(),
      parameters: z.array(parameter).optional(),
      history: z.array(revisionSummary).optional(),
      executions: z.array(execution).max(5).optional(),
    }),
  ),
  lessons: z.array(suggestion.extend({ id, createdAt: instant })),
  suggestions: z.array(suggestion),
  plan: draft.optional(),
  proposalId: id.optional(),
});
export type State = z.infer<typeof state>;
export type Draft = z.infer<typeof draft>;
export type Objective = z.infer<typeof goal>;
export type PlanRequest = Extract<Change, { action: 'plan' }>;
