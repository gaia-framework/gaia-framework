import { z } from 'zod';
import { scope } from '../Inputs.js';
import { outlook } from './Contract.js';

const minutes = z.number().int().min(1).max(1440);
const time = z.iso.datetime();
const version = z.number().int().nonnegative();
const base = scope.extend({ revision: version });
const budget = {
  availableMinutes: minutes.optional(),
  availableUntil: time.optional(),
};

export const scenario = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('target'), targetAt: time }),
  z.strictObject({ type: z.literal('delay_start'), startAt: time }),
  z.strictObject({ type: z.literal('busy'), startAt: time, endAt: time }),
  z.strictObject({ type: z.literal('dependency'), availableAt: time }),
  z.strictObject({ type: z.literal('effort'), step: z.number().int().positive(), minutes }),
  z.strictObject({ type: z.literal('prioritize'), beforeGoalId: z.uuid() }),
]);

const choice = { goalId: z.uuid(), scenario };
export const compareRequest = base.extend(choice);
export const nextRequest = base.extend({ ...budget, goalId: z.uuid().optional() });
export const planningFields = { ...budget, scenario: scenario.optional(), revision: version.optional() };
export type PlanningRequest =
  (Omit<z.infer<typeof nextRequest>, 'revision'> & { revision?: number }) | z.infer<typeof compareRequest>;
export type Scenario = z.infer<typeof scenario>;
const summary = { revision: version, asOf: time, limitations: z.array(z.string()) };

export const nextResponse = z.strictObject({
  ...summary,
  status: z.enum(['recommended', 'no_fit', 'uncertain']),
  availableMinutes: z.number().int().nonnegative(),
  recommendation: z
    .strictObject({
      goalId: z.uuid().optional(),
      itemId: z.uuid().optional(),
      title: z.string(),
      step: z.string().optional(),
      estimatedMinutes: minutes,
      estimateSource: z.enum(['owner', 'history', 'default']),
      reason: z.string(),
    })
    .optional(),
});

export const comparison = z.strictObject({
  ...summary,
  assumption: z.string(),
  current: outlook.optional(),
  proposed: outlook.optional(),
  affected: z.array(
    z.strictObject({
      goalId: z.uuid(),
      title: z.string(),
      before: z.string(),
      after: z.string(),
    }),
  ),
});
